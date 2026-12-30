import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Loader2,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  DEFAULT_TARGET_REPO,
  PREF_KEYS,
  getDefaultClientId,
  isValidClientId,
  parseRepoSlug,
  resolveLauncherConfig,
} from "./config.ts";
import {
  FOREGROUND_STATUS_POLL_INTERVAL_MS,
  GitHubApiError,
  GitHubAuthError,
  NETWORK_WAITING_MESSAGE,
  buildCodespaceIdeUrl,
  createCodespace,
  fetchGitHubUser,
  findTargetCodespace,
  getTransitionalCtaLabel,
  isCodespaceRunning,
  isCodespaceTransitioning,
  isPrimaryCtaDisabledForState,
  listCodespaces,
  pollForAccessToken,
  requestDeviceCode,
  shouldForegroundPollCodespace,
  startCodespace,
  stopCodespaceOrRefresh,
  waitForCodespaceReady,
  waitForCodespaceShutdown,
  type CodespaceSummary,
  type DeviceCodeResponse,
  type DevicePollStatus,
  type DevicePollTrigger,
  type DevboxProgressLabel,
  type GitHubUser,
  type ShutdownPollTrigger,
} from "./github.ts";
import {
  copyText,
  isDocumentHidden,
  openExternalBrowser,
  readPref,
  removePref,
  subscribeLifecycleEvents,
  writePref,
} from "./native.ts";

type Screen = "booting" | "welcome" | "device" | "dashboard";

function BrandMark() {
  return (
    <div
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#28364e] bg-[#121926]"
      aria-hidden="true"
    >
      <svg
        width="22"
        height="22"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path
          d="M5.5 14.5C4.5 11.4 6.2 7.8 9.6 6.2C13 4.6 17 5.7 18.7 8.8"
          stroke="#5b9dff"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d="M18.6 10.6C19.3 13.7 17.5 17 14.2 18.4C10.9 19.7 7.2 18.6 5.6 15.8"
          stroke="#98a8c0"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray="2 3"
        />
        <circle cx="12" cy="12" r="2.6" fill="#eef2f8" />
        <circle cx="18.7" cy="8.8" r="1.8" fill="#5b9dff" />
      </svg>
    </div>
  );
}

function StatusBadge({ state }: { state: string | null }) {
  if (!state) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2a3952] bg-[#182233] px-2.5 py-1 text-xs font-medium text-[#98a8c0]">
        <span className="h-2 w-2 rounded-full bg-[#6c7d97]" />
        No Devbox yet
      </span>
    );
  }
  if (state === "Available") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#1d5b47] bg-[#102b24] px-2.5 py-1 text-xs font-medium text-[#34d399]">
        <span className="h-2 w-2 rounded-full bg-[#34d399]" />
        Available
      </span>
    );
  }
  if (isCodespaceTransitioning(state)) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-[#5c481c] bg-[#2a2110] px-2.5 py-1 text-xs font-medium text-[#fbbf24]">
        <Loader2 className="h-3 w-3 animate-spin" />
        {state}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2a3952] bg-[#182233] px-2.5 py-1 text-xs font-medium text-[#98a8c0]">
      <span className="h-2 w-2 rounded-full bg-[#8a9ab3]" />
      {state}
    </span>
  );
}

function formatCodeDisplay(code: string): string {
  const clean = code.trim();
  if (clean.includes("-")) {
    return clean.replace("-", " - ");
  }
  return clean;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof GitHubAuthError || err instanceof GitHubApiError) {
    return err.message;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return "Something went wrong. Check your connection and try again.";
}

export function App() {
  const [screen, setScreen] = useState<Screen>("booting");
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<GitHubUser | null>(null);
  const [avatarFailed, setAvatarFailed] = useState(false);

  const [customClientId, setCustomClientId] = useState("");
  const [customRepo, setCustomRepo] = useState("");
  const [clientIdDraft, setClientIdDraft] = useState("");
  const [repoDraft, setRepoDraft] = useState(DEFAULT_TARGET_REPO);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);

  const [deviceData, setDeviceData] = useState<DeviceCodeResponse | null>(null);
  const [pollInterval, setPollInterval] = useState(5);
  const [devicePollStatus, setDevicePollStatus] = useState<DevicePollStatus>({
    kind: "polling",
    intervalSeconds: 5,
  });
  const [copied, setCopied] = useState(false);
  const [isStartingAuth, setIsStartingAuth] = useState(false);

  const [codespace, setCodespace] = useState<CodespaceSummary | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isWorking, setIsWorking] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [progressLabel, setProgressLabel] =
    useState<DevboxProgressLabel | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [infoNote, setInfoNote] = useState<string | null>(null);
  const [shutdownPollNonce, setShutdownPollNonce] = useState(0);
  const [isAppForeground, setIsAppForeground] = useState<boolean>(
    () => !isDocumentHidden(),
  );

  const authAbortRef = useRef<AbortController | null>(null);
  const pollTriggerRef = useRef<DevicePollTrigger | null>(null);
  const isAppForegroundRef = useRef<boolean>(!isDocumentHidden());
  const wakeAbortRef = useRef<AbortController | null>(null);
  const shutdownAbortRef = useRef<AbortController | null>(null);
  const shutdownPollTriggerRef = useRef<ShutdownPollTrigger | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dashboardMutationSeqRef = useRef(0);
  const refreshInFlightRef = useRef<Promise<CodespaceSummary | null> | null>(
    null,
  );
  const lastAutoRefreshAtRef = useRef(0);
  const liveStateRef = useRef({
    screen: "booting" as Screen,
    token: null as string | null,
    targetRepoFullName: DEFAULT_TARGET_REPO,
    hasUser: false,
    isWorking: false,
    isStopping: false,
  });

  const activeConfig = useMemo(
    () =>
      resolveLauncherConfig({
        clientId: customClientId,
        repo: customRepo,
      }),
    [customClientId, customRepo],
  );

  const clearTimersAndControllers = useCallback(() => {
    pollTriggerRef.current = null;
    authAbortRef.current?.abort();
    authAbortRef.current = null;
    wakeAbortRef.current?.abort();
    wakeAbortRef.current = null;
    shutdownPollTriggerRef.current = null;
    shutdownAbortRef.current?.abort();
    shutdownAbortRef.current = null;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    liveStateRef.current = {
      screen,
      token,
      targetRepoFullName: activeConfig.fullName,
      hasUser: user !== null,
      isWorking,
      isStopping,
    };
  }, [activeConfig.fullName, isStopping, isWorking, screen, token, user]);

  useEffect(() => clearTimersAndControllers, [clearTimersAndControllers]);

  const handleSignOut = useCallback(
    async (message?: string) => {
      dashboardMutationSeqRef.current += 1;
      refreshInFlightRef.current = null;
      lastAutoRefreshAtRef.current = 0;
      clearTimersAndControllers();
      await removePref(PREF_KEYS.githubToken);
      setToken(null);
      setUser(null);
      setAvatarFailed(false);
      setCodespace(null);
      setDeviceData(null);
      setProgressLabel(null);
      setIsWorking(false);
      setIsStopping(false);
      setIsRefreshing(false);
      setIsStartingAuth(false);
      setInfoNote(null);
      setError(message ?? null);
      setScreen("welcome");
    },
    [clearTimersAndControllers],
  );

  const refreshDashboard = useCallback(
    async (
      activeToken: string,
      targetRepoFullName: string,
      options: {
        includeProfile?: boolean;
        silent?: boolean;
        suppressError?: boolean;
        preserveError?: boolean;
        minIntervalMs?: number;
      } = {},
    ): Promise<CodespaceSummary | null> => {
      const minIntervalMs = options.minIntervalMs ?? 0;
      if (minIntervalMs > 0) {
        if (refreshInFlightRef.current) {
          return refreshInFlightRef.current;
        }
        if (Date.now() - lastAutoRefreshAtRef.current < minIntervalMs) {
          return null;
        }
      }

      const seq = ++dashboardMutationSeqRef.current;
      const includeProfile = options.includeProfile ?? true;
      const silent = options.silent ?? false;
      const suppressError = options.suppressError ?? silent;
      lastAutoRefreshAtRef.current = Date.now();

      if (!silent) {
        setIsRefreshing(true);
      }

      let task: Promise<CodespaceSummary | null> | null = null;
      task = (async () => {
        try {
          const [profile, allSpaces] = await Promise.all([
            includeProfile ? fetchGitHubUser(activeToken) : Promise.resolve(null),
            listCodespaces(activeToken),
          ]);

          if (seq !== dashboardMutationSeqRef.current) {
            return null;
          }

          if (profile) {
            setUser(profile);
            setAvatarFailed(false);
          }
          const match = findTargetCodespace(allSpaces, targetRepoFullName);
          setCodespace(match);
          if (match?.state === "ShuttingDown") {
            setInfoNote(
              "Workspace stopping to save your free monthly core-hours.",
            );
            setShutdownPollNonce((prev) => prev + 1);
          } else if (
            match?.state === "Shutdown" ||
            match?.state === "Stopped"
          ) {
            setInfoNote((prev) =>
              prev ===
              "Workspace stopping to save your free monthly core-hours."
                ? "Workspace stopped. Free monthly core-hours paused."
                : prev,
            );
          } else if (!match || match.state === "Available") {
            setInfoNote((prev) =>
              prev &&
              (prev.startsWith("Workspace stop") ||
                prev.startsWith("Workspace was already stopped") ||
                prev.startsWith("Still shutting down on GitHub."))
                ? null
                : prev,
            );
          }
          if (!options.preserveError) {
            setError(null);
          }
          return match;
        } catch (err) {
          if (seq !== dashboardMutationSeqRef.current) {
            return null;
          }
          if (err instanceof GitHubApiError && err.isUnauthorized) {
            await handleSignOut("Your GitHub session expired. Sign in again.");
            return null;
          }
          if (!suppressError) {
            setError(formatErrorMessage(err));
          }
          return null;
        } finally {
          if (refreshInFlightRef.current === task) {
            refreshInFlightRef.current = null;
          }
          if (!silent) {
            setIsRefreshing(false);
          }
        }
      })();

      refreshInFlightRef.current = task;
      return task;
    },
    [handleSignOut],
  );

  useEffect(() => {
    const initialForeground = !isDocumentHidden();
    isAppForegroundRef.current = initialForeground;
    setIsAppForeground(initialForeground);

    return subscribeLifecycleEvents({
      onBackground: () => {
        isAppForegroundRef.current = false;
        setIsAppForeground(false);
      },
      onForeground: () => {
        isAppForegroundRef.current = true;
        setIsAppForeground(true);
        pollTriggerRef.current?.checkNow({ graceDelayMs: 300 });
        if (shutdownPollTriggerRef.current) {
          shutdownPollTriggerRef.current.checkNow();
          return;
        }
        const live = liveStateRef.current;
        if (
          live.screen === "dashboard" &&
          live.token &&
          !live.isWorking &&
          !live.isStopping
        ) {
          void refreshDashboard(live.token, live.targetRepoFullName, {
            includeProfile: !live.hasUser,
            silent: false,
            suppressError: true,
            minIntervalMs: 1000,
          });
        }
      },
    });
  }, [refreshDashboard]);

  useEffect(() => {
    let cancelled = false;

    async function hydrate() {
      try {
        const [savedToken, savedClientId, savedRepo] = await Promise.all([
          readPref(PREF_KEYS.githubToken),
          readPref(PREF_KEYS.customClientId),
          readPref(PREF_KEYS.customRepo),
        ]);
        if (cancelled) return;

        const cleanClientId = savedClientId?.trim() ?? "";
        const cleanRepo = savedRepo?.trim() ?? "";
        setCustomClientId(cleanClientId);
        setCustomRepo(cleanRepo);
        setClientIdDraft(cleanClientId);
        setRepoDraft(cleanRepo || DEFAULT_TARGET_REPO);

        if (!savedToken) {
          setScreen("welcome");
          return;
        }

        const resolved = resolveLauncherConfig({
          clientId: cleanClientId,
          repo: cleanRepo,
        });

        setToken(savedToken);
        setScreen("dashboard");
        await refreshDashboard(savedToken, resolved.fullName);
      } catch {
        if (!cancelled) {
          setScreen("welcome");
        }
      }
    }

    void hydrate();
    return () => {
      cancelled = true;
    };
  }, [refreshDashboard]);

  const handleStartSignIn = useCallback(async () => {
    setError(null);
    setInfoNote(null);
    setCopied(false);
    setIsStartingAuth(true);

    authAbortRef.current?.abort();
    const controller = new AbortController();
    authAbortRef.current = controller;

    try {
      const codeRes = await requestDeviceCode(activeConfig.clientId);
      if (controller.signal.aborted) return;

      setDeviceData(codeRes);
      setPollInterval(codeRes.interval);
      setDevicePollStatus({ kind: "polling", intervalSeconds: codeRes.interval });
      setScreen("device");
      setIsStartingAuth(false);

      const authResult = await pollForAccessToken({
        clientId: activeConfig.clientId,
        deviceCode: codeRes.device_code,
        intervalSeconds: codeRes.interval,
        expiresInSeconds: codeRes.expires_in,
        signal: controller.signal,
        isPaused: () => !isAppForegroundRef.current,
        onIntervalChange: setPollInterval,
        onStatusChange: (status) => {
          if (!controller.signal.aborted) {
            setDevicePollStatus(status);
          }
        },
        onReady: (trigger) => {
          if (authAbortRef.current === controller) {
            pollTriggerRef.current = trigger;
          }
        },
      });

      if (controller.signal.aborted) return;

      pollTriggerRef.current = null;
      await writePref(PREF_KEYS.githubToken, authResult.accessToken);
      setToken(authResult.accessToken);
      setDeviceData(null);
      setScreen("dashboard");
      await refreshDashboard(authResult.accessToken, activeConfig.fullName);
    } catch (err) {
      if (isAbortError(err)) return;
      pollTriggerRef.current = null;
      setIsStartingAuth(false);
      setDeviceData(null);
      setError(formatErrorMessage(err));
      setScreen("welcome");
    } finally {
      if (authAbortRef.current === controller) {
        pollTriggerRef.current = null;
        authAbortRef.current = null;
      }
    }
  }, [activeConfig.clientId, activeConfig.fullName, refreshDashboard]);

  const handleCheckAuthNow = useCallback(() => {
    if (!pollTriggerRef.current || devicePollStatus.kind === "checking") return;
    setError(null);
    pollTriggerRef.current.checkNow({ graceDelayMs: 0, manual: true });
  }, [devicePollStatus.kind]);

  const handleCancelAuth = useCallback(() => {
    pollTriggerRef.current = null;
    authAbortRef.current?.abort();
    authAbortRef.current = null;
    setDeviceData(null);
    setDevicePollStatus({ kind: "polling", intervalSeconds: 5 });
    setIsStartingAuth(false);
    setCopied(false);
    setError(null);
    setScreen("welcome");
  }, []);

  const handleCopyCode = useCallback(async () => {
    if (!deviceData) return;
    const ok = await copyText(deviceData.user_code);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 2400);
    } else {
      setError("Could not copy automatically. Long-press the code to copy it.");
    }
  }, [deviceData]);

  const handleOpenGitHubVerify = useCallback(async () => {
    if (!deviceData) return;
    setError(null);
    try {
      await openExternalBrowser(deviceData.verification_uri, {
        fullscreen: false,
      });
    } catch {
      setError(`Open ${deviceData.verification_uri} in your browser to authorize.`);
    }
  }, [deviceData]);

  const handleOpenIde = useCallback(async (target: CodespaceSummary) => {
    const ideUrl = buildCodespaceIdeUrl(target.name);
    await openExternalBrowser(ideUrl, { fullscreen: true });
  }, []);

  useEffect(() => {
    if (
      screen !== "dashboard" ||
      !token ||
      !codespace?.name ||
      codespace.state !== "ShuttingDown"
    ) {
      return;
    }

    const controller = new AbortController();
    shutdownAbortRef.current?.abort();
    shutdownAbortRef.current = controller;

    void waitForCodespaceShutdown({
      token,
      codespaceName: codespace.name,
      pollIntervalMs: 3000,
      timeoutMs: 90_000,
      signal: controller.signal,
      isPaused: () => !isAppForegroundRef.current,
      onReady: (trigger) => {
        if (shutdownAbortRef.current === controller) {
          shutdownPollTriggerRef.current = trigger;
        }
      },
      onUpdate: (latest) => {
        if (!controller.signal.aborted) {
          setCodespace(latest);
        }
      },
    })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.status === "shutdown") {
          setInfoNote("Workspace stopped. Free monthly core-hours paused.");
        } else if (result.status === "not_found") {
          setCodespace(null);
          setInfoNote(null);
        } else if (result.status === "state_changed") {
          setInfoNote(null);
        } else if (result.status === "timeout") {
          setInfoNote(
            "Still shutting down on GitHub. Tap refresh in a moment.",
          );
        }
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        if (err instanceof GitHubApiError && err.isUnauthorized) {
          void handleSignOut("Your GitHub session expired. Sign in again.");
          return;
        }
        setError(formatErrorMessage(err));
      })
      .finally(() => {
        if (shutdownAbortRef.current === controller) {
          shutdownPollTriggerRef.current = null;
          shutdownAbortRef.current = null;
        }
      });

    return () => {
      controller.abort();
      if (shutdownAbortRef.current === controller) {
        shutdownPollTriggerRef.current = null;
        shutdownAbortRef.current = null;
      }
    };
  }, [
    codespace?.name,
    codespace?.state,
    handleSignOut,
    screen,
    shutdownPollNonce,
    token,
  ]);

  useEffect(() => {
    if (
      screen !== "dashboard" ||
      !token ||
      !codespace?.name ||
      !isAppForeground ||
      isWorking ||
      isStopping ||
      !shouldForegroundPollCodespace(codespace.state)
    ) {
      return;
    }

    const timer = setInterval(() => {
      const live = liveStateRef.current;
      if (!isAppForegroundRef.current || live.isWorking || live.isStopping) {
        return;
      }
      void refreshDashboard(token, activeConfig.fullName, {
        includeProfile: !live.hasUser,
        silent: true,
        minIntervalMs: 1000,
      });
    }, FOREGROUND_STATUS_POLL_INTERVAL_MS);

    return () => {
      clearInterval(timer);
    };
  }, [
    activeConfig.fullName,
    codespace?.name,
    codespace?.state,
    isAppForeground,
    isStopping,
    isWorking,
    refreshDashboard,
    screen,
    token,
  ]);

  const handleLaunchOrOpen = useCallback(async () => {
    if (
      !token ||
      isWorking ||
      isStopping ||
      isPrimaryCtaDisabledForState(codespace?.state)
    ) {
      return;
    }
    setError(null);
    setInfoNote(null);

    if (codespace && isCodespaceRunning(codespace.state)) {
      try {
        await handleOpenIde(codespace);
      } catch (err) {
        setError(formatErrorMessage(err));
      }
      return;
    }

    dashboardMutationSeqRef.current += 1;
    wakeAbortRef.current?.abort();
    const controller = new AbortController();
    wakeAbortRef.current = controller;
    setIsWorking(true);

    try {
      let target = codespace;
      let isCreating = false;

      if (!target) {
        isCreating = true;
        setProgressLabel("Creating Devbox...");
        target = await createCodespace(token, activeConfig.owner, activeConfig.repo);
        if (controller.signal.aborted) return;
        dashboardMutationSeqRef.current += 1;
        setCodespace(target);
      } else if (
        target.state === "Shutdown" ||
        target.state === "Stopped" ||
        target.state === "Unknown"
      ) {
        setProgressLabel("Waking Devbox...");
        target = await startCodespace(token, target.name);
        if (controller.signal.aborted) return;
        dashboardMutationSeqRef.current += 1;
        setCodespace(target);
      }

      const ready = await waitForCodespaceReady({
        token,
        codespaceName: target.name,
        isCreating,
        signal: controller.signal,
        onProgress: (update) => {
          setProgressLabel(update.label);
          if (update.codespace) {
            dashboardMutationSeqRef.current += 1;
            setCodespace(update.codespace);
          }
        },
      });

      if (controller.signal.aborted) return;
      dashboardMutationSeqRef.current += 1;
      setCodespace(ready);
      setProgressLabel("Ready");
      await handleOpenIde(ready);
    } catch (err) {
      if (isAbortError(err)) {
        setProgressLabel(null);
        return;
      }
      if (err instanceof GitHubApiError && err.isUnauthorized) {
        await handleSignOut("Your GitHub session expired. Sign in again.");
        return;
      }
      setError(formatErrorMessage(err));
      setProgressLabel(null);
    } finally {
      if (wakeAbortRef.current === controller) {
        wakeAbortRef.current = null;
      }
      setIsWorking(false);
    }
  }, [
    activeConfig.owner,
    activeConfig.repo,
    codespace,
    handleOpenIde,
    handleSignOut,
    isStopping,
    isWorking,
    token,
  ]);

  const handleCancelWake = useCallback(() => {
    wakeAbortRef.current?.abort();
    wakeAbortRef.current = null;
    setIsWorking(false);
    setProgressLabel(null);
  }, []);

  const handleStopWorkspace = useCallback(async () => {
    if (
      !token ||
      !codespace ||
      isStopping ||
      codespace.state === "ShuttingDown"
    ) {
      return;
    }
    dashboardMutationSeqRef.current += 1;
    setError(null);
    setInfoNote(null);
    wakeAbortRef.current?.abort();
    wakeAbortRef.current = null;
    setIsWorking(false);
    setProgressLabel(null);
    setIsStopping(true);

    try {
      const outcome = await stopCodespaceOrRefresh(token, codespace.name);
      dashboardMutationSeqRef.current += 1;
      if (outcome.status === "stopped") {
        setCodespace(outcome.codespace);
        setInfoNote("Workspace stopped. Free monthly core-hours paused.");
      } else if (outcome.status === "already_stopped") {
        setCodespace(outcome.codespace);
        setInfoNote(
          "Workspace was already stopped. Free monthly core-hours paused.",
        );
      } else if (outcome.status === "stopping") {
        setCodespace(outcome.codespace);
        setInfoNote("Workspace stopping to save your free monthly core-hours.");
        setShutdownPollNonce((prev) => prev + 1);
      } else if (outcome.status === "not_found") {
        setCodespace(null);
        const refreshed = await refreshDashboard(token, activeConfig.fullName, {
          includeProfile: false,
        });
        if (!refreshed) {
          setInfoNote("Workspace was already stopped or removed on GitHub.");
        }
      } else {
        setCodespace(outcome.codespace);
        setError(outcome.message);
      }
    } catch (err) {
      if (err instanceof GitHubApiError && err.isUnauthorized) {
        await handleSignOut("Your GitHub session expired. Sign in again.");
        return;
      }
      setError(formatErrorMessage(err));
      await refreshDashboard(token, activeConfig.fullName, {
        includeProfile: false,
        silent: true,
        preserveError: true,
      });
    } finally {
      setIsStopping(false);
    }
  }, [activeConfig.fullName, codespace, handleSignOut, isStopping, refreshDashboard, token]);

  const handleSaveAdvanced = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      setSettingsMessage(null);
      setError(null);

      const nextClientId = clientIdDraft.trim();
      const nextRepo = repoDraft.trim();

      if (nextClientId && !isValidClientId(nextClientId)) {
        setSettingsMessage("Client ID format looks invalid.");
        return;
      }

      if (nextRepo && !parseRepoSlug(nextRepo)) {
        setSettingsMessage("Enter the repository as owner/repo.");
        return;
      }

      const normalizedRepo =
        nextRepo && nextRepo.toLowerCase() !== DEFAULT_TARGET_REPO.toLowerCase()
          ? nextRepo
          : "";

      if (nextClientId) {
        await writePref(PREF_KEYS.customClientId, nextClientId);
      } else {
        await removePref(PREF_KEYS.customClientId);
      }

      if (normalizedRepo) {
        await writePref(PREF_KEYS.customRepo, normalizedRepo);
      } else {
        await removePref(PREF_KEYS.customRepo);
      }

      setCustomClientId(nextClientId);
      setCustomRepo(normalizedRepo);
      setRepoDraft(normalizedRepo || DEFAULT_TARGET_REPO);
      setSettingsMessage("Settings saved on this device.");

      if (token) {
        const resolved = resolveLauncherConfig({
          clientId: nextClientId,
          repo: normalizedRepo,
        });
        await refreshDashboard(token, resolved.fullName);
      }
    },
    [clientIdDraft, refreshDashboard, repoDraft, token],
  );

  const handleResetAdvanced = useCallback(async () => {
    await Promise.all([
      removePref(PREF_KEYS.customClientId),
      removePref(PREF_KEYS.customRepo),
    ]);
    setCustomClientId("");
    setCustomRepo("");
    setClientIdDraft("");
    setRepoDraft(DEFAULT_TARGET_REPO);
    setSettingsMessage("Restored default Client ID and repository.");
    if (token) {
      await refreshDashboard(token, DEFAULT_TARGET_REPO);
    }
  }, [refreshDashboard, token]);

  const transitionalLabel = useMemo(
    () => getTransitionalCtaLabel(codespace?.state),
    [codespace?.state],
  );

  const isPrimaryCtaBusy =
    isWorking ||
    isStopping ||
    isPrimaryCtaDisabledForState(codespace?.state);

  const showPrimarySpinner =
    isWorking || isStopping || Boolean(transitionalLabel);

  const primaryCtaLabel = useMemo(() => {
    if (isStopping) return "Stopping Devbox...";
    if (isWorking && progressLabel) return progressLabel;
    if (transitionalLabel) return transitionalLabel;
    if (!codespace) return "Create & Launch IDE";
    if (isCodespaceRunning(codespace.state)) return "Open IDE";
    return "Wake & Open IDE";
  }, [codespace, isStopping, isWorking, progressLabel, transitionalLabel]);

  const showStopButton =
    Boolean(codespace) &&
    (isCodespaceRunning(codespace?.state ?? "") ||
      (isCodespaceTransitioning(codespace?.state ?? "") &&
        codespace?.state !== "ShuttingDown"));

  const machineLabel =
    codespace?.machine?.name ||
    codespace?.machine?.display_name ||
    "basicLinux32gb (2 cores)";

  const idleMinutes =
    codespace?.idle_timeout_minutes ?? DEFAULT_IDLE_TIMEOUT_MINUTES;

  const userInitial = (user?.login?.charAt(0) || "G").toUpperCase();

  return (
    <div className="flex min-h-[100dvh] w-full flex-col bg-[#0b101b] text-[#eef2f8] pt-safe pb-safe">
      <main className="mx-auto flex w-full max-w-[440px] flex-1 flex-col px-5">
        <header className="flex items-start justify-between gap-3 pb-7 pt-2">
          <div className="flex items-center gap-3">
            <BrandMark />
            <div className="min-w-0">
              <h1 className="text-[20px] font-semibold leading-tight tracking-[-0.02em] text-[#eef2f8]">
                Zero Gravity IDE
              </h1>
              <p className="mt-0.5 text-[13px] leading-snug text-[#98a8c0]">
                Unofficial mobile workspace for{" "}
                <code className="font-mono text-[12px] text-[#c7d6ec]">agy</code>
              </p>
            </div>
          </div>

          {screen === "dashboard" && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="mt-1 inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-2 text-[12px] font-medium text-[#98a8c0] transition-colors hover:bg-[#182233] hover:text-[#eef2f8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9dff]"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          )}
        </header>

        {error && (
          <div
            role="alert"
            className="mb-5 flex items-start gap-2.5 rounded-xl border border-[#5f2a2a] bg-[#241317] px-3.5 py-3 text-[13px] leading-snug text-[#fca5a5]"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#f87171]" />
            <p className="flex-1 break-words">{error}</p>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="shrink-0 rounded p-0.5 text-[#fca5a5] hover:bg-[#3a1d22]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {screen === "booting" && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12 text-[#98a8c0]">
            <Loader2 className="h-6 w-6 animate-spin text-[#5b9dff]" />
            <p className="text-[13px]">Checking saved GitHub session...</p>
          </div>
        )}

        {screen === "welcome" && (
          <section className="flex flex-1 flex-col">
            <p className="text-[15px] leading-relaxed text-[#c6d2e4]">
              Launch your personal Linux Devbox inside your own free GitHub
              Codespaces tier and code straight from your phone.
            </p>

            <ol className="mt-6 divide-y divide-[#1d283b] border-y border-[#1d283b]">
              <li className="flex items-start gap-3.5 py-4">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#2d3e5b] bg-[#121926] text-[12px] font-semibold text-[#5b9dff]">
                  1
                </span>
                <div>
                  <p className="text-[14px] font-medium text-[#eef2f8]">
                    Sign in with GitHub
                  </p>
                  <p className="mt-0.5 text-[13px] leading-snug text-[#98a8c0]">
                    Uses device code sign-in with Codespaces access only.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3.5 py-4">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#2d3e5b] bg-[#121926] text-[12px] font-semibold text-[#5b9dff]">
                  2
                </span>
                <div>
                  <p className="text-[14px] font-medium text-[#eef2f8]">
                    Auto-start free cloud Devbox
                  </p>
                  <p className="mt-0.5 text-[13px] leading-snug text-[#98a8c0]">
                    Creates or wakes a 2-core workspace with a{" "}
                    {`${DEFAULT_IDLE_TIMEOUT_MINUTES}-minute idle`} stop.
                  </p>
                </div>
              </li>
              <li className="flex items-start gap-3.5 py-4">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#2d3e5b] bg-[#121926] text-[12px] font-semibold text-[#5b9dff]">
                  3
                </span>
                <div>
                  <p className="text-[14px] font-medium text-[#eef2f8]">
                    Sign in with Google &amp; code
                  </p>
                  <p className="mt-0.5 text-[13px] leading-snug text-[#98a8c0]">
                    Connect your Antigravity account inside the opened IDE.
                  </p>
                </div>
              </li>
            </ol>

            <div className="mt-7">
              <button
                type="button"
                disabled={isStartingAuth}
                onClick={() => void handleStartSignIn()}
                className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-[#5b9dff] px-4 py-3 text-[15px] font-semibold text-[#07111f] transition-colors hover:bg-[#78b0ff] disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9dff]"
              >
                {isStartingAuth ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Requesting code...
                  </>
                ) : (
                  "Sign in with GitHub"
                )}
              </button>

              <p className="mt-3 flex items-center justify-center gap-1.5 text-center text-[12px] text-[#6c7d97]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#5b9dff]" />
                Token stays strictly on this device. $0 hosting.
              </p>
            </div>
          </section>
        )}

        {screen === "device" && deviceData && (
          <section className="flex flex-1 flex-col">
            <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-[#eef2f8]">
              Enter your GitHub device code
            </h2>
            <p className="mt-1.5 text-[14px] leading-snug text-[#98a8c0]">
              Tap the code to copy it, then open GitHub and approve access.
            </p>

            <button
              type="button"
              onClick={() => void handleCopyCode()}
              className="mt-6 flex w-full flex-col items-center justify-center gap-2 rounded-2xl border border-[#2c3c57] bg-[#121926] px-4 py-7 text-center transition-colors active:bg-[#182233] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9dff]"
            >
              <span className="font-mono text-[32px] font-semibold leading-none tracking-[0.12em] text-[#eef2f8] select-all">
                {formatCodeDisplay(deviceData.user_code)}
              </span>
              <span
                aria-live="polite"
                className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#5b9dff]"
              >
                {copied ? (
                  <>
                    <Check className="h-4 w-4 text-[#34d399]" />
                    <span className="text-[#34d399]">Copied to clipboard</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Tap code to copy
                  </>
                )}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleOpenGitHubVerify()}
              className="mt-5 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-[#5b9dff] px-4 py-3 text-[15px] font-semibold text-[#07111f] transition-colors hover:bg-[#78b0ff] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9dff]"
            >
              <ExternalLink className="h-4 w-4" />
              Open GitHub &amp; Authorize
            </button>

            <button
              type="button"
              disabled={devicePollStatus.kind === "checking"}
              onClick={handleCheckAuthNow}
              className="mt-3 flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#2c3c57] bg-[#121926] px-4 py-2.5 text-[14px] font-medium text-[#eef2f8] transition-colors hover:bg-[#182233] disabled:opacity-65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9dff]"
            >
              <RefreshCw
                className={`h-4 w-4 text-[#5b9dff] ${
                  devicePollStatus.kind === "checking" ? "animate-spin" : ""
                }`}
              />
              {devicePollStatus.kind === "checking"
                ? "Checking authorization..."
                : "I've Authorized — Check Now"}
            </button>

            <div
              aria-live="polite"
              className={`mt-5 flex items-center justify-center gap-2.5 text-center text-[13px] ${
                devicePollStatus.kind === "network_waiting" ||
                devicePollStatus.kind === "paused"
                  ? "text-[#cbd5e1]"
                  : "text-[#98a8c0]"
              }`}
            >
              <Loader2
                className={`h-4 w-4 shrink-0 animate-spin ${
                  devicePollStatus.kind === "network_waiting" ||
                  devicePollStatus.kind === "paused"
                    ? "text-[#fbbf24]"
                    : "text-[#5b9dff]"
                }`}
              />
              <span>
                {devicePollStatus.kind === "network_waiting"
                  ? devicePollStatus.message
                  : devicePollStatus.kind === "paused"
                    ? NETWORK_WAITING_MESSAGE
                    : devicePollStatus.kind === "checking"
                      ? "Checking authorization now..."
                      : `Waiting for authorization (checking every ${pollInterval}s)...`}
              </span>
            </div>

            <button
              type="button"
              onClick={handleCancelAuth}
              className="mt-6 flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[#233046] bg-transparent px-4 py-2.5 text-[14px] font-medium text-[#98a8c0] transition-colors hover:bg-[#121926] hover:text-[#eef2f8]"
            >
              Cancel
            </button>
          </section>
        )}

        {screen === "dashboard" && (
          <section className="flex flex-1 flex-col">
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#1d283b] bg-[#121926] px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                {user?.avatar_url && !avatarFailed ? (
                  <img
                    src={user.avatar_url}
                    alt={`${user.login} avatar`}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="h-8 w-8 shrink-0 rounded-full border border-[#2a3952] object-cover"
                  />
                ) : (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#2a3952] bg-[#182233] text-[13px] font-semibold text-[#eef2f8]">
                    {userInitial}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="truncate text-[14px] font-medium text-[#eef2f8]">
                    {user?.login ? `@${user.login}` : "GitHub connected"}
                  </p>
                  <p className="truncate text-[12px] text-[#6c7d97]">
                    {user?.name || "Personal Codespaces account"}
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={isRefreshing || !token}
                onClick={() =>
                  token && void refreshDashboard(token, activeConfig.fullName)
                }
                aria-label="Refresh workspace status"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#233046] bg-[#182233] text-[#98a8c0] transition-colors hover:text-[#eef2f8] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
                />
              </button>
            </div>

            <div className="mt-4 rounded-2xl border border-[#233046] bg-[#121926] p-4">
              <div className="flex items-center justify-between gap-2">
                <StatusBadge state={codespace?.state ?? null} />
                <span className="text-[12px] text-[#6c7d97]">Port 8787</span>
              </div>

              <h2 className="mt-3.5 truncate text-[17px] font-semibold text-[#eef2f8]">
                {codespace?.display_name || codespace?.name || "No Devbox created"}
              </h2>

              <p className="mt-1 truncate font-mono text-[12px] text-[#98a8c0]">
                {codespace?.repository?.full_name || activeConfig.fullName}
              </p>

              <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 border-t border-[#1d283b] pt-3 text-[12px] text-[#98a8c0]">
                <span>{machineLabel}</span>
                <span>{idleMinutes}m auto-stop</span>
              </div>

              {(isWorking || progressLabel) && (
                <div
                  aria-live="polite"
                  className="mt-3.5 flex items-center gap-2 rounded-lg border border-[#273854] bg-[#0e1522] px-3 py-2 text-[13px] text-[#c7d6ec]"
                >
                  {isWorking ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#5b9dff]" />
                  ) : (
                    <Check className="h-4 w-4 shrink-0 text-[#34d399]" />
                  )}
                  <span className="font-medium">{progressLabel ?? "Working..."}</span>
                </div>
              )}

              {infoNote && (
                <p className="mt-3 text-[12px] leading-snug text-[#98a8c0]">
                  {infoNote}
                </p>
              )}
            </div>

            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                disabled={isPrimaryCtaBusy}
                onClick={() => void handleLaunchOrOpen()}
                className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-xl bg-[#5b9dff] px-4 py-3 text-[15px] font-semibold text-[#07111f] transition-colors hover:bg-[#78b0ff] disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#5b9dff]"
              >
                {showPrimarySpinner ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : !codespace ? (
                  <Plus className="h-4 w-4" />
                ) : isCodespaceRunning(codespace.state) ? (
                  <ExternalLink className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4 fill-current" />
                )}
                {primaryCtaLabel}
              </button>

              {isWorking && (
                <button
                  type="button"
                  onClick={handleCancelWake}
                  className="flex min-h-[42px] w-full items-center justify-center rounded-xl border border-[#233046] bg-transparent px-4 py-2 text-[13px] font-medium text-[#98a8c0] hover:bg-[#121926] hover:text-[#eef2f8]"
                >
                  Stop waiting
                </button>
              )}

              {showStopButton && (
                <button
                  type="button"
                  disabled={isStopping}
                  onClick={() => void handleStopWorkspace()}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#492c2e] bg-[#1d1419] px-4 py-2.5 text-[14px] font-medium text-[#fca5a5] transition-colors hover:bg-[#271820] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f87171]"
                >
                  {isStopping ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Stopping workspace...
                    </>
                  ) : (
                    <>
                      <Square className="h-3.5 w-3.5 fill-current" />
                      Stop Workspace (Save Free Hours)
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="mt-5 rounded-xl border border-[#1d283b] bg-[#0f1623] px-3.5 py-3 text-[13px] leading-snug text-[#98a8c0]">
              <p className="font-medium text-[#d6e0f0]">
                First time? Sign in with Google inside the IDE banner.
              </p>
              <p className="mt-1 text-[12px] text-[#6c7d97]">
                If the page is still booting right after waking, wait a few
                seconds and pull to refresh.
              </p>
            </div>
          </section>
        )}

        <footer className="mt-auto pt-7">
          <div className="border-t border-[#1a2436] pt-3">
            <button
              type="button"
              onClick={() => setAdvancedOpen((prev) => !prev)}
              aria-expanded={advancedOpen}
              className="flex w-full items-center justify-between py-2 text-left text-[12px] font-medium text-[#6c7d97] transition-colors hover:text-[#98a8c0]"
            >
              <span>Advanced: Custom Client ID / Repo</span>
              {advancedOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0" />
              )}
            </button>

            {advancedOpen && (
              <form
                onSubmit={(e) => void handleSaveAdvanced(e)}
                className="mt-2 space-y-3 rounded-xl border border-[#233046] bg-[#121926] p-3.5"
              >
                <div>
                  <label
                    htmlFor="custom-client-id"
                    className="block text-[12px] font-medium text-[#c6d2e4]"
                  >
                    GitHub OAuth Client ID (public)
                  </label>
                  <input
                    id="custom-client-id"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={getDefaultClientId()}
                    value={clientIdDraft}
                    onChange={(e) => setClientIdDraft(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2a3952] bg-[#0b101b] px-3 py-2 font-mono text-[13px] text-[#eef2f8] placeholder-[#52627b] focus:border-[#5b9dff] focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="custom-repo"
                    className="block text-[12px] font-medium text-[#c6d2e4]"
                  >
                    Devbox Repository (owner/repo)
                  </label>
                  <input
                    id="custom-repo"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={DEFAULT_TARGET_REPO}
                    value={repoDraft}
                    onChange={(e) => setRepoDraft(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[#2a3952] bg-[#0b101b] px-3 py-2 font-mono text-[13px] text-[#eef2f8] placeholder-[#52627b] focus:border-[#5b9dff] focus:outline-none"
                  />
                </div>

                {settingsMessage && (
                  <p className="text-[12px] text-[#98a8c0]">{settingsMessage}</p>
                )}

                <div className="flex gap-2">
                  <button
                    type="submit"
                    className="min-h-[40px] flex-1 rounded-lg bg-[#233552] px-3 py-2 text-[13px] font-medium text-[#eef2f8] hover:bg-[#2d4368]"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleResetAdvanced()}
                    className="min-h-[40px] rounded-lg border border-[#2a3952] px-3 py-2 text-[13px] font-medium text-[#98a8c0] hover:text-[#eef2f8]"
                  >
                    Reset
                  </button>
                </div>
              </form>
            )}
          </div>

          <p className="mt-3 text-center text-[11px] leading-snug text-[#55657e]">
            Independent open-source community project; not affiliated with or
            endorsed by Google.
          </p>
        </footer>
      </main>
    </div>
  );
}
