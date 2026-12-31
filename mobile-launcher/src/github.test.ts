import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCodespaceIdeUrl,
  createCodespace,
  findTargetCodespace,
  FOREGROUND_STATUS_POLL_INTERVAL_MS,
  getCodespace,
  getRepositoryId,
  getTransitionalCtaLabel,
  GitHubApiError,
  GitHubAuthError,
  isPrimaryCtaDisabledForState,
  isTransientNetworkError,
  listCodespaces,
  mapCodespaceProgress,
  NETWORK_WAITING_MESSAGE,
  pollDeviceTokenOnce,
  pollForAccessToken,
  requestDeviceCode,
  selectLowestCost2CoreMachine,
  shouldForegroundPollCodespace,
  stopCodespaceOrRefresh,
  waitForCodespaceReady,
  waitForCodespaceShutdown,
  type CodespaceSummary,
  type DevicePollStatus,
  type DevicePollTrigger,
  type HttpClient,
  type HttpRequestOptions,
  type HttpResponse,
  type ShutdownPollTrigger,
} from "./github.ts";
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  LAUNCHER_VERSION,
  REPO_LINKS,
  parseRepoSlug,
  resolveLauncherConfig,
} from "./config.ts";
import {
  formatEllipsis,
  formatMachineSpec,
  formatStatusStripProgress,
  getBusyPrimaryCtaLabel,
  getMachineRawLabel,
  getStatusPresentation,
  resolveLiveStatusPresentation,
} from "./telemetry.ts";

describe("Device Flow authentication", () => {
  it("requests a device code with scope codespace read:user", async () => {
    let capturedBody: Record<string, unknown> | undefined;
    let capturedUrl = "";

    const mockHttp: HttpClient = async (req) => {
      capturedUrl = req.url;
      capturedBody = req.data;
      return {
        status: 200,
        data: {
          device_code: "dev_123",
          user_code: "ABCD-EFGH",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        },
      };
    };

    const res = await requestDeviceCode("Ov23lihHfcMKO3NsEk3k", mockHttp);
    assert.equal(capturedUrl, "https://github.com/login/device/code");
    assert.equal(capturedBody?.client_id, "Ov23lihHfcMKO3NsEk3k");
    assert.equal(capturedBody?.scope, "codespace read:user");
    assert.equal(res.user_code, "ABCD-EFGH");
    assert.equal(res.interval, 5);
  });

  it("handles authorization_pending, slow_down, and success during polling", async () => {
    const queue: HttpResponse[] = [
      { status: 200, data: { error: "authorization_pending" } },
      { status: 200, data: { error: "slow_down", interval: 10 } },
      {
        status: 200,
        data: {
          access_token: "gho_test_token_value",
          token_type: "bearer",
          scope: "codespace read:user",
        },
      },
    ];
    const sleepCalls: number[] = [];
    const intervalUpdates: number[] = [];

    const mockHttp: HttpClient = async () => queue.shift()!;

    const result = await pollForAccessToken({
      clientId: "Ov23lihHfcMKO3NsEk3k",
      deviceCode: "dev_abc",
      intervalSeconds: 5,
      expiresInSeconds: 600,
      httpClient: mockHttp,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      onIntervalChange: (next) => {
        intervalUpdates.push(next);
      },
    });

    assert.equal(result.accessToken, "gho_test_token_value");
    assert.deepEqual(sleepCalls, [5000, 5000, 10000]);
    assert.deepEqual(intervalUpdates, [10]);
  });

  it("increments interval by 5s when slow_down omits interval", async () => {
    const mockHttp: HttpClient = async () => ({
      status: 200,
      data: JSON.stringify({ error: "slow_down" }),
    });

    const result = await pollDeviceTokenOnce(
      "Ov23lihHfcMKO3NsEk3k",
      "dev_abc",
      5,
      mockHttp,
    );
    assert.deepEqual(result, { status: "slow_down", intervalSeconds: 10 });
  });

  it("returns clear errors for expired_token and access_denied", async () => {
    const expiredHttp: HttpClient = async () => ({
      status: 200,
      data: { error: "expired_token" },
    });
    const deniedHttp: HttpClient = async () => ({
      status: 200,
      data: { error: "access_denied" },
    });

    await assert.rejects(
      () =>
        pollForAccessToken({
          clientId: "Ov23lihHfcMKO3NsEk3k",
          deviceCode: "dev_1",
          intervalSeconds: 5,
          httpClient: expiredHttp,
          sleep: async () => {},
        }),
      (err: unknown) => err instanceof GitHubAuthError && err.code === "expired_token",
    );

    await assert.rejects(
      () =>
        pollForAccessToken({
          clientId: "Ov23lihHfcMKO3NsEk3k",
          deviceCode: "dev_2",
          intervalSeconds: 5,
          httpClient: deniedHttp,
          sleep: async () => {},
        }),
      (err: unknown) => err instanceof GitHubAuthError && err.code === "access_denied",
    );
  });

  it("stops immediately when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const mockHttp: HttpClient = async () => {
      throw new Error("should not call http when aborted");
    };

    await assert.rejects(
      () =>
        pollForAccessToken({
          clientId: "Ov23lihHfcMKO3NsEk3k",
          deviceCode: "dev_abort",
          intervalSeconds: 5,
          signal: controller.signal,
          httpClient: mockHttp,
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
    );
  });

  it("retries across transient Android DNS, fetch, timeout, and HTTP 5xx errors until success", async () => {
    const events: Array<HttpResponse | Error> = [
      new Error('Unable to resolve host "github.com": No address associated with hostname'),
      new TypeError("Failed to fetch"),
      new Error("NetworkError when attempting to fetch resource."),
      new Error("Socket timeout while connecting"),
      { status: 502, data: "Bad Gateway" },
      { status: 503, data: { error: "temporarily_unavailable" } },
      {
        status: 200,
        data: {
          access_token: "gho_recovered_token",
          token_type: "bearer",
          scope: "codespace read:user",
        },
      },
    ];
    const observedStatuses: DevicePollStatus[] = [];
    const sleepCalls: number[] = [];

    const mockHttp: HttpClient = async () => {
      const next = events.shift();
      if (!next) {
        throw new Error("unexpected extra poll");
      }
      if (next instanceof Error) {
        throw next;
      }
      return next;
    };

    assert.equal(
      isTransientNetworkError(
        new Error('Unable to resolve host "github.com": No address associated with hostname'),
      ),
      true,
    );
    assert.equal(isTransientNetworkError(new GitHubAuthError("access_denied", "nope")), false);

    const result = await pollForAccessToken({
      clientId: "Ov23lihHfcMKO3NsEk3k",
      deviceCode: "dev_dns_recovery",
      intervalSeconds: 5,
      expiresInSeconds: 600,
      httpClient: mockHttp,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      onStatusChange: (status) => {
        observedStatuses.push(status);
      },
    });

    assert.equal(result.accessToken, "gho_recovered_token");
    assert.equal(sleepCalls.length, 7);
    assert.ok(
      observedStatuses.some(
        (status) =>
          status.kind === "network_waiting" &&
          status.message === NETWORK_WAITING_MESSAGE,
      ),
    );
  });

  it("stops cleanly on expired_token or access_denied even after transient errors", async () => {
    const expiredQueue: Array<HttpResponse | Error> = [
      new Error('Unable to resolve host "github.com": No address associated with hostname'),
      { status: 200, data: { error: "expired_token" } },
    ];
    const deniedQueue: Array<HttpResponse | Error> = [
      { status: 504, data: {} },
      { status: 200, data: { error: "access_denied" } },
    ];

    await assert.rejects(
      () =>
        pollForAccessToken({
          clientId: "Ov23lihHfcMKO3NsEk3k",
          deviceCode: "dev_exp_after_err",
          intervalSeconds: 5,
          httpClient: async () => {
            const next = expiredQueue.shift()!;
            if (next instanceof Error) throw next;
            return next;
          },
          sleep: async () => {},
        }),
      (err: unknown) => err instanceof GitHubAuthError && err.code === "expired_token",
    );

    await assert.rejects(
      () =>
        pollForAccessToken({
          clientId: "Ov23lihHfcMKO3NsEk3k",
          deviceCode: "dev_denied_after_504",
          intervalSeconds: 5,
          httpClient: async () => {
            const next = deniedQueue.shift()!;
            if (next instanceof Error) throw next;
            return next;
          },
          sleep: async () => {},
        }),
      (err: unknown) => err instanceof GitHubAuthError && err.code === "access_denied",
    );
  });

  it("stops with expired_token when expires_at deadline is reached during transient errors", async () => {
    let fakeNow = 1_000_000;
    let pollCalls = 0;

    await assert.rejects(
      () =>
        pollForAccessToken({
          clientId: "Ov23lihHfcMKO3NsEk3k",
          deviceCode: "dev_timeout",
          intervalSeconds: 5,
          expiresInSeconds: 12,
          now: () => fakeNow,
          sleep: async (ms) => {
            fakeNow += ms;
          },
          httpClient: async () => {
            pollCalls += 1;
            throw new Error('Unable to resolve host "github.com": No address associated with hostname');
          },
        }),
      (err: unknown) => err instanceof GitHubAuthError && err.code === "expired_token",
    );

    assert.equal(pollCalls, 2);
  });

  it("skips polling while paused and wakes immediately when triggered", async () => {
    let paused = true;
    let pollCalls = 0;
    let trigger: DevicePollTrigger | undefined;
    const statuses: DevicePollStatus[] = [];

    let releaseSleep: (() => void) | null = null;
    const fakeSleep = (ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (ms <= 500) {
          resolve();
          return;
        }
        const onAbort = () => {
          const err = new Error("wake");
          err.name = "AbortError";
          reject(err);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        releaseSleep = () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
      });

    const promise = pollForAccessToken({
      clientId: "Ov23lihHfcMKO3NsEk3k",
      deviceCode: "dev_pause_wake",
      intervalSeconds: 5,
      expiresInSeconds: 600,
      isPaused: () => paused,
      onReady: (t) => {
        trigger = t;
      },
      onStatusChange: (status) => {
        statuses.push(status);
      },
      sleep: fakeSleep,
      httpClient: async () => {
        pollCalls += 1;
        return {
          status: 200,
          data: {
            access_token: "gho_after_resume",
            token_type: "bearer",
            scope: "codespace read:user",
          },
        };
      },
    });

    // Advance one scheduled interval while backgrounded -> must skip network poll.
    releaseSleep!();
    await new Promise((r) => setImmediate(r));
    assert.equal(pollCalls, 0);
    assert.ok(statuses.some((s) => s.kind === "paused"));

    // Simulate returning to foreground -> immediate wake poll succeeds.
    paused = false;
    trigger!.checkNow({ graceDelayMs: 300 });
    const result = await promise;
    assert.equal(result.accessToken, "gho_after_resume");
    assert.equal(pollCalls, 1);
  });

  it("ignores overlapping manual checkNow triggers while a poll is already in flight", async () => {
    let pollCalls = 0;
    let trigger: DevicePollTrigger | undefined;
    let resolveInFlight: ((res: HttpResponse) => void) | null = null;

    const promise = pollForAccessToken({
      clientId: "Ov23lihHfcMKO3NsEk3k",
      deviceCode: "dev_inflight",
      intervalSeconds: 5,
      expiresInSeconds: 600,
      onReady: (t) => {
        trigger = t;
      },
      sleep: (_ms, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => {
              const err = new Error("wake");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        }),
      httpClient: () => {
        pollCalls += 1;
        return new Promise<HttpResponse>((resolve) => {
          resolveInFlight = resolve;
        });
      },
    });

    trigger!.checkNow({ manual: true, graceDelayMs: 0 });
    await new Promise((r) => setImmediate(r));
    assert.equal(pollCalls, 1);

    // Second manual tap while first request is in flight must not duplicate HTTP calls.
    trigger!.checkNow({ manual: true, graceDelayMs: 0 });
    await new Promise((r) => setImmediate(r));
    assert.equal(pollCalls, 1);

    resolveInFlight!({
      status: 200,
      data: {
        access_token: "gho_single_flight",
        token_type: "bearer",
        scope: "codespace read:user",
      },
    });

    const result = await promise;
    assert.equal(result.accessToken, "gho_single_flight");
    assert.equal(pollCalls, 1);
  });
});

describe("Codespaces machine selection and matching", () => {
  it("prefers basicLinux32gb when available", () => {
    const chosen = selectLowestCost2CoreMachine([
      { name: "standardLinux32gb", cpus: 4, memory_in_bytes: 16e9, storage_in_bytes: 32e9 },
      { name: "basicLinux32gb", cpus: 2, memory_in_bytes: 8e9, storage_in_bytes: 32e9 },
      { name: "other2Core", cpus: 2, memory_in_bytes: 4e9, storage_in_bytes: 16e9 },
    ]);
    assert.equal(chosen, "basicLinux32gb");
  });

  it("picks the lowest-cost 2-core fallback when basicLinux32gb is absent", () => {
    const chosen = selectLowestCost2CoreMachine([
      { name: "fourCore16gb", cpus: 4, memory_in_bytes: 16e9, storage_in_bytes: 32e9 },
      { name: "twoCore8gb64d", cpus: 2, memory_in_bytes: 8e9, storage_in_bytes: 64e9 },
      { name: "twoCore8gb32d", cpus: 2, memory_in_bytes: 8e9, storage_in_bytes: 32e9 },
      { name: "twoCore4gb32d", cpus: 2, memory_in_bytes: 4e9, storage_in_bytes: 32e9 },
    ]);
    assert.equal(chosen, "twoCore4gb32d");
  });

  it("falls back to basicLinux32gb when machines list is empty", () => {
    assert.equal(selectLowestCost2CoreMachine([]), "basicLinux32gb");
  });

  it("matches exact target repo before forks named mobile-antigravity-ide", () => {
    const codespaces: CodespaceSummary[] = [
      {
        name: "fork-space-1",
        state: "Available",
        repository: {
          full_name: "someuser/mobile-antigravity-ide",
          name: "mobile-antigravity-ide",
        },
      },
      {
        name: "main-space-2",
        state: "Shutdown",
        repository: {
          full_name: "InertGold/mobile-antigravity-ide",
          name: "mobile-antigravity-ide",
        },
      },
    ];
    assert.equal(
      findTargetCodespace(codespaces, "InertGold/mobile-antigravity-ide")?.name,
      "main-space-2",
    );
  });

  it("falls back to a fork named mobile-antigravity-ide", () => {
    const codespaces: CodespaceSummary[] = [
      {
        name: "unrelated-app",
        state: "Available",
        repository: { full_name: "me/other-repo", name: "other-repo" },
      },
      {
        name: "my-fork-devbox",
        state: "Shutdown",
        repository: {
          full_name: "me/mobile-antigravity-ide",
          name: "mobile-antigravity-ide",
        },
      },
    ];
    assert.equal(
      findTargetCodespace(codespaces, "InertGold/mobile-antigravity-ide")?.name,
      "my-fork-devbox",
    );
  });
});

describe("URL construction, progress states, and repo config", () => {
  it("constructs the port 8787 Codespaces URL", () => {
    assert.equal(
      buildCodespaceIdeUrl("silver-orbit-x9abc"),
      "https://silver-orbit-x9abc-8787.app.github.dev",
    );
  });

  it("rejects invalid codespace names for URL construction", () => {
    assert.throws(() => buildCodespaceIdeUrl("evil.com/path?x=1"));
    assert.throws(() => buildCodespaceIdeUrl(""));
  });

  it("maps creating, waking, starting bridge, and ready progress states", async () => {
    assert.deepEqual(mapCodespaceProgress("Queued", true), {
      phase: "creating",
      label: "Creating Devbox...",
    });
    assert.deepEqual(mapCodespaceProgress("Starting", false), {
      phase: "waking",
      label: "Waking Devbox...",
    });

    const states = ["Queued", "Starting", "Available"];
    const observedLabels: string[] = [];

    const ready = await waitForCodespaceReady({
      token: "gho_test",
      codespaceName: "zero-gravity-123",
      isCreating: true,
      pollIntervalMs: 1,
      bridgeGraceMs: 1,
      httpClient: async () => ({
        status: 200,
        data: { name: "zero-gravity-123", state: states.shift() ?? "Available" },
      }),
      sleep: async () => {},
      onProgress: (update) => observedLabels.push(update.label),
    });

    assert.equal(ready.state, "Available");
    assert.deepEqual(observedLabels, [
      "Creating Devbox...",
      "Waking Devbox...",
      "Starting Bridge...",
      "Ready",
    ]);
  });

  it("validates custom repo slugs and defaults cleanly", () => {
    assert.equal(parseRepoSlug("InertGold/mobile-antigravity-ide")?.fullName, "InertGold/mobile-antigravity-ide");
    assert.equal(parseRepoSlug("bad/../../repo"), null);
    assert.equal(parseRepoSlug("only-owner"), null);

    const cfg = resolveLauncherConfig({ clientId: "", repo: "invalid" });
    assert.equal(cfg.clientId, "Ov23lihHfcMKO3NsEk3k");
    assert.equal(cfg.fullName, "InertGold/mobile-antigravity-ide");
    assert.equal(cfg.isCustomClientId, false);
    assert.equal(cfg.isCustomRepo, false);
  });
});

describe("ShuttingDown polling and transitional primary CTA helpers", () => {
  it("disables primary CTA and supplies labels for ShuttingDown and transitional states", () => {
    const disabledCases: Array<[string, string]> = [
      ["ShuttingDown", "Stopping Devbox..."],
      ["Starting", "Starting Devbox..."],
      ["Queued", "Creating Devbox..."],
      ["Provisioning", "Provisioning Devbox..."],
      ["Rebuilding", "Rebuilding Devbox..."],
      ["Updating", "Updating Devbox..."],
    ];

    for (const [state, expectedLabel] of disabledCases) {
      assert.equal(isPrimaryCtaDisabledForState(state), true, `expected ${state} disabled`);
      assert.equal(getTransitionalCtaLabel(state), expectedLabel);
    }

    const enabledCases: Array<string | null | undefined> = [
      null,
      undefined,
      "Available",
      "Shutdown",
      "Stopped",
      "Unknown",
    ];
    for (const state of enabledCases) {
      assert.equal(
        isPrimaryCtaDisabledForState(state),
        false,
        `expected ${String(state)} enabled`,
      );
      assert.equal(getTransitionalCtaLabel(state), null);
    }
  });

  it("polls GET /user/codespaces/{name} every 3s until ShuttingDown flips to Shutdown", async () => {
    const queue = ["ShuttingDown", "ShuttingDown", "Shutdown"];
    const sleepCalls: number[] = [];
    const requestedUrls: string[] = [];
    const observedStates: string[] = [];
    let fakeNow = 10_000;

    const result = await waitForCodespaceShutdown({
      token: "gho_test",
      codespaceName: "zero-gravity-box",
      pollIntervalMs: 3000,
      timeoutMs: 90_000,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleepCalls.push(ms);
        fakeNow += ms;
      },
      httpClient: async (req) => {
        requestedUrls.push(req.url);
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: queue.shift() ?? "Shutdown" },
        };
      },
      onUpdate: (cs) => observedStates.push(cs.state),
    });

    assert.equal(result.status, "shutdown");
    assert.equal(result.codespace?.state, "Shutdown");
    assert.deepEqual(sleepCalls, [3000, 3000, 3000]);
    assert.deepEqual(observedStates, ["ShuttingDown", "ShuttingDown", "Shutdown"]);
    assert.ok(
      requestedUrls.every(
        (url) => url === "https://api.github.com/user/codespaces/zero-gravity-box",
      ),
    );
  });

  it("stops cleanly with timeout after 90s when remaining ShuttingDown", async () => {
    let fakeNow = 0;
    let calls = 0;

    const result = await waitForCodespaceShutdown({
      token: "gho_test",
      codespaceName: "zero-gravity-box",
      pollIntervalMs: 3000,
      timeoutMs: 90_000,
      now: () => fakeNow,
      sleep: async (ms) => {
        fakeNow += ms;
      },
      httpClient: async () => {
        calls += 1;
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: "ShuttingDown" },
        };
      },
    });

    assert.equal(result.status, "timeout");
    assert.equal(result.codespace?.state, "ShuttingDown");
    assert.equal(calls, 29);
  });

  it("pauses shutdown polling while backgrounded, resumes on checkNow, and handles transient errors", async () => {
    let paused = true;
    let pollCalls = 0;
    let trigger: ShutdownPollTrigger | undefined;
    let releaseSleep: (() => void) | null = null;

    const promise = waitForCodespaceShutdown({
      token: "gho_test",
      codespaceName: "zero-gravity-box",
      pollIntervalMs: 3000,
      timeoutMs: 90_000,
      isPaused: () => paused,
      onReady: (t) => {
        trigger = t;
      },
      sleep: (_ms, signal) =>
        new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            const err = new Error("wake");
            err.name = "AbortError";
            reject(err);
          };
          signal?.addEventListener("abort", onAbort, { once: true });
          releaseSleep = () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          };
        }),
      httpClient: async () => {
        pollCalls += 1;
        if (pollCalls === 1) {
          throw new TypeError("Failed to fetch");
        }
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: "Shutdown" },
        };
      },
    });

    // Interval fires while backgrounded -> no network request.
    releaseSleep!();
    await new Promise((r) => setImmediate(r));
    assert.equal(pollCalls, 0);

    // Return to foreground -> immediate poll hits transient error and stays alive.
    paused = false;
    trigger!.checkNow();
    await new Promise((r) => setImmediate(r));
    assert.equal(pollCalls, 1);

    // Next interval completes Shutdown.
    releaseSleep!();
    const result = await promise;
    assert.equal(result.status, "shutdown");
    assert.equal(result.codespace?.state, "Shutdown");
    assert.equal(pollCalls, 2);
  });

  it("propagates 401 unauthorized and handles 404 or AbortSignal cleanly", async () => {
    await assert.rejects(
      () =>
        waitForCodespaceShutdown({
          token: "gho_expired",
          codespaceName: "zero-gravity-box",
          sleep: async () => {},
          httpClient: async () => ({ status: 401, data: { message: "Bad credentials" } }),
        }),
      (err: unknown) => err instanceof GitHubApiError && err.isUnauthorized,
    );

    const missing = await waitForCodespaceShutdown({
      token: "gho_test",
      codespaceName: "zero-gravity-box",
      sleep: async () => {},
      httpClient: async () => ({ status: 404, data: { message: "Not Found" } }),
    });
    assert.deepEqual(missing, { status: "not_found", codespace: null });

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () =>
        waitForCodespaceShutdown({
          token: "gho_test",
          codespaceName: "zero-gravity-box",
          signal: controller.signal,
          httpClient: async () => {
            throw new Error("should not run when aborted");
          },
        }),
      (err: unknown) => err instanceof Error && err.name === "AbortError",
    );
  });
});

describe("60m idle timeout, no-store status fetches, and resilient stop", () => {
  it("defaults idle timeout to 60 minutes and creates via GET /repos/{owner}/{repo} -> POST /user/codespaces", async () => {
    assert.equal(DEFAULT_IDLE_TIMEOUT_MINUTES, 60);

    const requests: HttpRequestOptions[] = [];
    const mockHttp: HttpClient = async (req) => {
      requests.push(req);
      if (
        req.method === "GET" &&
        req.url === "https://api.github.com/repos/InertGold/mobile-antigravity-ide"
      ) {
        return {
          status: 200,
          data: { id: 987654321 },
        };
      }
      if (
        req.method === "GET" &&
        req.url ===
          "https://api.github.com/repos/InertGold/mobile-antigravity-ide/codespaces/machines"
      ) {
        return {
          status: 200,
          data: {
            machines: [
              {
                name: "twoCore4gb32d",
                cpus: 2,
                memory_in_bytes: 4e9,
                storage_in_bytes: 32e9,
              },
            ],
          },
        };
      }
      if (
        req.method === "POST" &&
        req.url === "https://api.github.com/user/codespaces"
      ) {
        return {
          status: 201,
          data: {
            name: "zero-gravity-new",
            state: "Queued",
            idle_timeout_minutes: 60,
          },
        };
      }
      throw new Error(`Unexpected request: ${req.method} ${req.url}`);
    };

    const created = await createCodespace(
      "gho_test",
      "InertGold",
      "mobile-antigravity-ide",
      mockHttp,
    );
    assert.equal(created.idle_timeout_minutes, 60);
    assert.deepEqual(
      requests.map((r) => `${r.method} ${r.url}`),
      [
        "GET https://api.github.com/repos/InertGold/mobile-antigravity-ide",
        "GET https://api.github.com/repos/InertGold/mobile-antigravity-ide/codespaces/machines",
        "POST https://api.github.com/user/codespaces",
      ],
    );

    const createReq = requests[2];
    assert.deepEqual(createReq.data, {
      repository_id: 987654321,
      ref: "main",
      machine: "twoCore4gb32d",
      display_name: "zero-gravity-ide",
      idle_timeout_minutes: 60,
    });
  });

  it("falls back to basicLinux32gb when codespaces/machines returns 403 or 404", async () => {
    for (const status of [403, 404]) {
      const requests: HttpRequestOptions[] = [];
      const mockHttp: HttpClient = async (req) => {
        requests.push(req);
        if (
          req.method === "GET" &&
          req.url ===
            "https://api.github.com/repos/InertGold/mobile-antigravity-ide"
        ) {
          return {
            status: 200,
            data: { id: 424242 },
          };
        }
        if (
          req.method === "GET" &&
          req.url ===
            "https://api.github.com/repos/InertGold/mobile-antigravity-ide/codespaces/machines"
        ) {
          return {
            status,
            data: {
              message:
                status === 403
                  ? "Must have admin rights to Repository."
                  : "Not Found",
            },
            headers: {
              "X-OAuth-Scopes": "codespace, read:user",
              "X-Accepted-OAuth-Scopes": "repo",
            },
          };
        }
        if (
          req.method === "POST" &&
          req.url === "https://api.github.com/user/codespaces"
        ) {
          return {
            status: 201,
            data: {
              name: "zero-gravity-fallback",
              state: "Queued",
              idle_timeout_minutes: 60,
            },
          };
        }
        throw new Error(`Unexpected request: ${req.method} ${req.url}`);
      };

      const created = await createCodespace(
        "gho_test",
        "InertGold",
        "mobile-antigravity-ide",
        mockHttp,
      );
      assert.equal(created.name, "zero-gravity-fallback");
      assert.deepEqual(
        requests.map((r) => `${r.method} ${r.url}`),
        [
          "GET https://api.github.com/repos/InertGold/mobile-antigravity-ide",
          "GET https://api.github.com/repos/InertGold/mobile-antigravity-ide/codespaces/machines",
          "POST https://api.github.com/user/codespaces",
        ],
      );
      assert.deepEqual(requests[2].data, {
        repository_id: 424242,
        ref: "main",
        machine: "basicLinux32gb",
        display_name: "zero-gravity-ide",
        idle_timeout_minutes: 60,
      });
    }
  });

  it("propagates non-403/404 errors from codespaces/machines and rejects invalid repository ids", async () => {
    await assert.rejects(
      () =>
        createCodespace(
          "gho_expired",
          "InertGold",
          "mobile-antigravity-ide",
          async (req) => {
            if (req.url.endsWith("/codespaces/machines")) {
              return { status: 401, data: { message: "Bad credentials" } };
            }
            return { status: 200, data: { id: 123 } };
          },
        ),
      (err: unknown) => err instanceof GitHubApiError && err.isUnauthorized,
    );

    await assert.rejects(
      () =>
        createCodespace(
          "gho_test",
          "InertGold",
          "mobile-antigravity-ide",
          async (req) => {
            if (req.url.endsWith("/codespaces/machines")) {
              return { status: 500, data: { message: "Server error" } };
            }
            return { status: 200, data: { id: 123 } };
          },
        ),
      (err: unknown) => err instanceof GitHubApiError && err.status === 500,
    );

    await assert.rejects(
      () =>
        getRepositoryId(
          "gho_test",
          "InertGold",
          "mobile-antigravity-ide",
          async () => ({ status: 200, data: { id: "not-a-number" } }),
        ),
      (err: unknown) =>
        err instanceof GitHubApiError &&
        err.status === 502 &&
        err.endpoint === "GET /repos/InertGold/mobile-antigravity-ide",
    );
  });

  it("enriches 403 GitHubApiError with endpoint and case-insensitive OAuth scope headers", async () => {
    // Mixed-case headers (CapacitorHttp on Android)
    await assert.rejects(
      () =>
        createCodespace(
          "gho_test",
          "InertGold",
          "mobile-antigravity-ide",
          async (req) => {
            if (req.method === "GET" && req.url.endsWith("/codespaces/machines")) {
              return { status: 403, data: { message: "Forbidden" } };
            }
            if (req.method === "GET") {
              return { status: 200, data: { id: 555 } };
            }
            return {
              status: 403,
              data: { message: "Must have admin rights to Repository." },
              headers: {
                "X-OAuth-Scopes": "codespace, read:user",
                "X-Accepted-OAuth-Scopes": "repo",
              },
            };
          },
        ),
      (err: unknown) => {
        assert.ok(err instanceof GitHubApiError);
        assert.equal(err.status, 403);
        assert.equal(err.endpoint, "POST /user/codespaces");
        assert.equal(err.oauthScopes, "codespace, read:user");
        assert.equal(err.acceptedOAuthScopes, "repo");
        assert.equal(
          err.message,
          "403 POST /user/codespaces: Must have admin rights to Repository. (token scopes: codespace, read:user; accepted: repo)",
        );
        return true;
      },
    );

    // Lowercase headers (Fetch API / WebView)
    await assert.rejects(
      () =>
        getCodespace("gho_test", "zero-gravity-box", async () => ({
          status: 403,
          data: { message: "Resource not accessible by integration" },
          headers: {
            "x-oauth-scopes": "read:user",
            "x-accepted-oauth-scopes": "codespace",
          },
        })),
      (err: unknown) => {
        assert.ok(err instanceof GitHubApiError);
        assert.equal(err.status, 403);
        assert.equal(err.endpoint, "GET /user/codespaces/zero-gravity-box");
        assert.equal(err.oauthScopes, "read:user");
        assert.equal(err.acceptedOAuthScopes, "codespace");
        assert.equal(
          err.message,
          "403 GET /user/codespaces/zero-gravity-box: Resource not accessible by integration (token scopes: read:user; accepted: codespace)",
        );
        return true;
      },
    );

    // Missing/empty headers default to "none" and "unspecified"
    await assert.rejects(
      () =>
        listCodespaces("gho_test", async () => ({
          status: 403,
          data: { message: "Denied" },
          headers: {
            "X-OAuth-Scopes": "   ",
          },
        })),
      (err: unknown) => {
        assert.ok(err instanceof GitHubApiError);
        assert.equal(err.status, 403);
        assert.equal(err.endpoint, "GET /user/codespaces");
        assert.equal(err.oauthScopes, undefined);
        assert.equal(err.acceptedOAuthScopes, undefined);
        assert.equal(
          err.message,
          "403 GET /user/codespaces: Denied (token scopes: none; accepted: unspecified)",
        );
        return true;
      },
    );
  });

  it("requests cache: no-store without CORS-unsafe Cache-Control headers on status GETs", async () => {
    const requests: HttpRequestOptions[] = [];
    const mockHttp: HttpClient = async (req) => {
      requests.push(req);
      if (req.url.endsWith("/user/codespaces")) {
        return { status: 200, data: { codespaces: [] } };
      }
      return {
        status: 200,
        data: { name: "zero-gravity-box", state: "Shutdown" },
      };
    };

    await listCodespaces("gho_test", mockHttp);
    await getCodespace("gho_test", "zero-gravity-box", mockHttp);

    assert.equal(requests.length, 2);
    for (const req of requests) {
      assert.equal(req.method, "GET");
      assert.equal(req.cache, "no-store");
      const headerKeys = Object.keys(req.headers ?? {}).map((k) =>
        k.toLowerCase(),
      );
      assert.equal(headerKeys.includes("cache-control"), false);
      assert.equal(headerKeys.includes("pragma"), false);
    }
  });

  it("enables 30s foreground polling only for Available and non-ShuttingDown transitional states", () => {
    assert.equal(FOREGROUND_STATUS_POLL_INTERVAL_MS, 30_000);

    const pollStates = [
      "Available",
      "Starting",
      "Queued",
      "Provisioning",
      "Rebuilding",
      "Exporting",
      "Moving",
      "Updating",
    ];
    for (const state of pollStates) {
      assert.equal(
        shouldForegroundPollCodespace(state),
        true,
        `expected ${state} to poll`,
      );
    }

    const idleStates: Array<string | null | undefined> = [
      null,
      undefined,
      "Shutdown",
      "Stopped",
      "ShuttingDown",
      "Unknown",
      "Failed",
      "Archived",
    ];
    for (const state of idleStates) {
      assert.equal(
        shouldForegroundPollCodespace(state),
        false,
        `expected ${String(state)} not to poll`,
      );
    }
  });

  it("recovers cleanly when stopping a Codespace that already shut down or was removed", async () => {
    const stoppedNow = await stopCodespaceOrRefresh(
      "gho_test",
      "zero-gravity-box",
      async (req) => {
        assert.equal(req.method, "POST");
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: "Shutdown" },
        };
      },
    );
    assert.deepEqual(stoppedNow, {
      status: "stopped",
      codespace: { name: "zero-gravity-box", state: "Shutdown" },
    });

    const alreadyStoppedRequests: HttpRequestOptions[] = [];
    const alreadyStopped = await stopCodespaceOrRefresh(
      "gho_test",
      "zero-gravity-box",
      async (req) => {
        alreadyStoppedRequests.push(req);
        if (req.method === "POST") {
          return {
            status: 409,
            data: { message: "Codespace is already stopped" },
          };
        }
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: "Shutdown" },
        };
      },
    );
    assert.deepEqual(alreadyStopped, {
      status: "already_stopped",
      codespace: { name: "zero-gravity-box", state: "Shutdown" },
    });
    assert.equal(alreadyStoppedRequests.length, 2);
    assert.equal(alreadyStoppedRequests[1].cache, "no-store");

    const alreadyStopping = await stopCodespaceOrRefresh(
      "gho_test",
      "zero-gravity-box",
      async (req) => {
        if (req.method === "POST") {
          return {
            status: 422,
            data: { message: "Codespace is shutting down" },
          };
        }
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: "ShuttingDown" },
        };
      },
    );
    assert.deepEqual(alreadyStopping, {
      status: "stopping",
      codespace: { name: "zero-gravity-box", state: "ShuttingDown" },
    });

    const deletedOnStop = await stopCodespaceOrRefresh(
      "gho_test",
      "zero-gravity-box",
      async () => ({ status: 404, data: { message: "Not Found" } }),
    );
    assert.deepEqual(deletedOnStop, { status: "not_found", codespace: null });

    const deletedOnRefresh = await stopCodespaceOrRefresh(
      "gho_test",
      "zero-gravity-box",
      async (req) => {
        if (req.method === "POST") {
          return { status: 400, data: { message: "Bad Request" } };
        }
        return { status: 404, data: { message: "Not Found" } };
      },
    );
    assert.deepEqual(deletedOnRefresh, { status: "not_found", codespace: null });

    const stillRunning = await stopCodespaceOrRefresh(
      "gho_test",
      "zero-gravity-box",
      async (req) => {
        if (req.method === "POST") {
          return { status: 409, data: { message: "Cannot stop right now" } };
        }
        return {
          status: 200,
          data: { name: "zero-gravity-box", state: "Available" },
        };
      },
    );
    assert.deepEqual(stillRunning, {
      status: "failed",
      codespace: { name: "zero-gravity-box", state: "Available" },
      message: "Cannot stop right now",
      errorStatus: 409,
    });

    await assert.rejects(
      () =>
        stopCodespaceOrRefresh("gho_expired", "zero-gravity-box", async () => ({
          status: 401,
          data: { message: "Bad credentials" },
        })),
      (err: unknown) => err instanceof GitHubApiError && err.isUnauthorized,
    );

    await assert.rejects(
      () =>
        stopCodespaceOrRefresh("gho_test", "zero-gravity-box", async (req) => {
          if (req.method === "POST") {
            return { status: 409, data: { message: "Conflict" } };
          }
          throw new TypeError("Failed to fetch");
        }),
      (err: unknown) => err instanceof GitHubApiError && err.status === 409,
    );
  });
});

describe("Telemetry formatting and launcher metadata", () => {
  it("formats basicLinux32gb and fallback machine specs cleanly", () => {
    assert.equal(formatMachineSpec("basicLinux32gb"), "2-Core · 32G");
    assert.equal(
      formatMachineSpec({
        name: "basicLinux32gb",
        cpus: 2,
        memory_in_bytes: 8 * 1024 ** 3,
      }),
      "2-Core · 32G",
    );
    assert.equal(
      formatMachineSpec({ name: "standardLinux32gb", cpus: 4 }),
      "4-Core · 32G",
    );
    assert.equal(
      formatMachineSpec({ name: "customLinux64gb", cpus: 4 }),
      "4-Core · 64G",
    );
    assert.equal(
      formatMachineSpec({
        name: "mysteryBox",
        cpus: 2,
        memory_in_bytes: 8 * 1024 ** 3,
      }),
      "2-Core · 8G",
    );
    assert.equal(formatMachineSpec({ name: "mysteryBox", cpus: 2 }), "2-Core");
    assert.equal(
      formatMachineSpec({ display_name: "4-core, 16 GB RAM, 64 GB storage" }),
      "4-Core · 64G",
    );
    assert.equal(
      formatMachineSpec({ display_name: "Standard GPU" }),
      "Standard GPU",
    );
    assert.equal(formatMachineSpec({ name: "unknownSku" }), "unknownSku");
    assert.equal(formatMachineSpec(null), "2-Core · 32G");
    assert.equal(formatMachineSpec("   "), "2-Core · 32G");
    assert.equal(
      getMachineRawLabel({ name: "basicLinux32gb", display_name: "2-core" }),
      "2-core",
    );
    assert.equal(getMachineRawLabel(null), "basicLinux32gb");
  });

  it("maps Codespace states to instrument status labels and semantic tones", () => {
    assert.equal(getStatusPresentation(null).label, "NO DEVBOX");
    assert.equal(getStatusPresentation(null).tone, "empty");

    assert.equal(getStatusPresentation("Available").label, "AVAILABLE");
    assert.equal(getStatusPresentation("Available").tone, "available");

    assert.equal(getStatusPresentation("Shutdown").label, "STOPPED");
    assert.equal(getStatusPresentation("Stopped").label, "STOPPED");
    assert.equal(getStatusPresentation("Shutdown").tone, "stopped");

    assert.equal(getStatusPresentation("Starting").label, "WAKING");
    assert.equal(getStatusPresentation("Starting").tone, "waking");
    assert.equal(getStatusPresentation("Queued").label, "QUEUED");

    assert.equal(getStatusPresentation("ShuttingDown").label, "STOPPING");
    assert.equal(getStatusPresentation("ShuttingDown").tone, "stopping");

    assert.equal(getStatusPresentation("Failed").label, "FAILED");
    assert.equal(getStatusPresentation("Failed").tone, "error");
  });

  it("formats trailing ASCII ellipses and exposes version + repo footer links", () => {
    assert.equal(formatEllipsis("Waking Devbox..."), "Waking Devbox…");
    assert.equal(formatEllipsis("Ready"), "Ready");
    assert.equal(LAUNCHER_VERSION, "1.2.2.1");
    assert.equal(
      REPO_LINKS.github,
      "https://github.com/InertGold/mobile-antigravity-ide",
    );
    assert.equal(
      REPO_LINKS.releases,
      "https://github.com/InertGold/mobile-antigravity-ide/releases",
    );
    assert.equal(
      REPO_LINKS.issues,
      "https://github.com/InertGold/mobile-antigravity-ide/issues",
    );
  });

  it("overrides beacon state while creating, waking, connecting, or stopping and formats busy CTA labels", () => {
    const waking = resolveLiveStatusPresentation({
      state: "Shutdown",
      isWorking: true,
      progressLabel: "Waking Devbox...",
    });
    assert.equal(waking.label, "WAKING");
    assert.equal(waking.tone, "waking");

    const creating = resolveLiveStatusPresentation({
      state: null,
      isWorking: true,
      progressLabel: "Creating Devbox...",
    });
    assert.equal(creating.label, "CREATING");
    assert.equal(creating.tone, "waking");

    const connecting = resolveLiveStatusPresentation({
      state: "Available",
      isWorking: true,
      progressLabel: "Starting Bridge...",
    });
    assert.equal(connecting.label, "CONNECTING");
    assert.equal(connecting.tone, "waking");

    const stopping = resolveLiveStatusPresentation({
      state: "Available",
      isStopping: true,
    });
    assert.equal(stopping.label, "STOPPING");
    assert.equal(stopping.tone, "stopping");

    const idleAvailable = resolveLiveStatusPresentation({
      state: "Available",
      isWorking: false,
      isStopping: false,
    });
    assert.equal(idleAvailable.label, "AVAILABLE");
    assert.equal(idleAvailable.tone, "available");

    assert.equal(
      formatStatusStripProgress("Starting Bridge...", 8787),
      "Waiting for bridge on :8787…",
    );
    assert.equal(
      formatStatusStripProgress("Waking Devbox...", 8787),
      "Waking Devbox…",
    );

    assert.equal(
      getBusyPrimaryCtaLabel({
        isWorking: true,
        progressLabel: "Waking Devbox...",
        state: "Shutdown",
      }),
      "Starting…",
    );
    assert.equal(
      getBusyPrimaryCtaLabel({
        isWorking: true,
        progressLabel: "Starting Bridge...",
        state: "Available",
      }),
      "Connecting…",
    );
    assert.equal(
      getBusyPrimaryCtaLabel({
        isStopping: true,
        state: "Available",
      }),
      "Stopping…",
    );
  });
});
