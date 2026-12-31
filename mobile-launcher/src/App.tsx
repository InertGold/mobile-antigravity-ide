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
import logoMarkUrl from "./assets/logo-mark.png";
import {
  DEFAULT_IDLE_TIMEOUT_MINUTES,
  DEFAULT_TARGET_REPO,
  IDE_PORT,
  LAUNCHER_VERSION,
  PREF_KEYS,
  REPO_LINKS,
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
import {
  formatMachineSpec,
  formatStatusStripProgress,
  getBusyPrimaryCtaLabel,
  getMachineRawLabel,
  resolveLiveStatusPresentation,
} from "./telemetry.ts";

type Screen = "booting" | "welcome" | "device" | "dashboard";

const TRANSITION_BUTTON_CLASSES =
  "transition-[background-color,border-color,color,transform,opacity] duration-150";
const FOCUS_RING_LIGHT =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#f1f5f9]";
const FOCUS_RING_DANGER =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fca5a5]";

function BrandMark() {
  return (
    <img
      src={logoMarkUrl}
      alt=""
      aria-hidden="true"
      width={64}
      height={64}
      className="pointer-events-none h-16 w-16 shrink-0 select-none object-contain"
      draggable={false}
    />
  );
}

function formatCodeDisplay(code: string): string {
  return code.trim().toUpperCase();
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
  const [setupNotesToggle, setSetupNotesToggle] = useState<boolean | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState<string | null>(null);
  const [hasLoadedDashboard, setHasLoadedDashboard] = useState(false);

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
      setHasLoadedDashboard(false);
      setSetupNotesToggle(null);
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
          setHasLoadedDashboard(true);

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
            if (match?.state === "Available") {
              setProgressLabel((prev) => (prev === "Ready" ? null : prev));
            }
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

  const handleOpenExternalLink = useCallback(async (url: string) => {
    setError(null);
    try {
      await openExternalBrowser(url, { fullscreen: false });
    } catch {
      setError(`Open ${url} in your browser.`);
    }
  }, []);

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

    const isCreatingRequest = !codespace;
    dashboardMutationSeqRef.current += 1;
    wakeAbortRef.current?.abort();
    const controller = new AbortController();
    wakeAbortRef.current = controller;
    setIsWorking(true);
    if (isCreatingRequest) {
      setProgressLabel("Creating Devbox...");
    }

    try {
      let target = codespace;
      let isCreating = isCreatingRequest;

      if (!target) {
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
      setProgressLabel(null);
      await handleOpenIde(ready);
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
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
        setIsWorking(false);
      }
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

  const primaryCtaLabel = useMemo(() => {
    if (isPrimaryCtaBusy) {
      return getBusyPrimaryCtaLabel({
        isStopping,
        isWorking,
        progressLabel,
        state: codespace?.state,
      });
    }
    if (!codespace) return "Create Workspace";
    if (isCodespaceRunning(codespace.state)) return "Open IDE";
    return "Wake & Open IDE";
  }, [codespace, isPrimaryCtaBusy, isStopping, isWorking, progressLabel]);

  const showStopButton =
    Boolean(codespace) &&
    (isCodespaceRunning(codespace?.state ?? "") ||
      (isCodespaceTransitioning(codespace?.state ?? "") &&
        codespace?.state !== "ShuttingDown"));

  const statusMeta = useMemo(
    () =>
      resolveLiveStatusPresentation({
        state: codespace?.state ?? null,
        isWorking,
        isStopping,
        progressLabel,
      }),
    [codespace?.state, isStopping, isWorking, progressLabel],
  );

  const computeSpec = useMemo(
    () => formatMachineSpec(codespace?.machine),
    [codespace?.machine],
  );

  const machineRawLabel = useMemo(
    () => getMachineRawLabel(codespace?.machine),
    [codespace?.machine],
  );

  const idleMinutes =
    codespace?.idle_timeout_minutes ?? DEFAULT_IDLE_TIMEOUT_MINUTES;

  const isSetupNotesExpanded =
    setupNotesToggle ?? (hasLoadedDashboard && codespace === null);

  const userInitial = (user?.login?.charAt(0) || "G").toUpperCase();

  const isCreatingBanner =
    isWorking && progressLabel === "Creating Devbox...";
  const hasActiveProgressBanner =
    isWorking ||
    (Boolean(progressLabel) && progressLabel !== "Ready") ||
    Boolean(transitionalLabel && codespace?.state !== "ShuttingDown");
  const isShuttingDownBanner =
    isStopping || codespace?.state === "ShuttingDown";
  const showCardErrorBanner = statusMeta.tone === "error";
  const showCardInfoBanner =
    Boolean(infoNote) && codespace?.state !== "Available";
  const showDynamicStatusStrip =
    isCreatingBanner ||
    hasActiveProgressBanner ||
    isShuttingDownBanner ||
    showCardErrorBanner ||
    showCardInfoBanner;

  const progressBannerText = useMemo(
    () =>
      formatStatusStripProgress(progressLabel ?? transitionalLabel, IDE_PORT),
    [progressLabel, transitionalLabel],
  );

  const workspaceHeading =
    codespace?.display_name || codespace?.name || "No workspace yet";

  const advancedAccordion = (
    <div>
      <button
        type="button"
        onClick={() => setAdvancedOpen((prev) => !prev)}
        aria-expanded={advancedOpen}
        className={`flex min-h-[44px] w-full items-center justify-between py-2 text-left text-[13px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
      >
        <span className="truncate">Advanced: Custom Client ID / Repo</span>
        {advancedOpen ? (
          <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-[#7c8aa0]" />
        ) : (
          <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-[#7c8aa0]" />
        )}
      </button>

      {advancedOpen && (
        <form
          onSubmit={(e) => void handleSaveAdvanced(e)}
          className="instrument-card mb-3 space-y-3 rounded-[10px] p-3.5"
        >
          <div>
            <label
              htmlFor="custom-client-id"
              className="block font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]"
            >
              GitHub OAuth Client ID (public)
            </label>
            <input
              id="custom-client-id"
              name="clientId"
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={getDefaultClientId()}
              value={clientIdDraft}
              onChange={(e) => setClientIdDraft(e.target.value)}
              className={`mt-1.5 w-full rounded-[6px] border border-[rgba(255,255,255,0.1)] bg-[#0c121c] px-3 py-2.5 font-mono text-[13px] text-[#f1f5f9] placeholder-[#7c8aa0] focus-visible:border-[rgba(255,255,255,0.28)] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            />
          </div>

          <div>
            <label
              htmlFor="custom-repo"
              className="block font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]"
            >
              Devbox Repository (owner/repo)
            </label>
            <input
              id="custom-repo"
              name="targetRepo"
              type="text"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder={DEFAULT_TARGET_REPO}
              value={repoDraft}
              onChange={(e) => setRepoDraft(e.target.value)}
              className={`mt-1.5 w-full rounded-[6px] border border-[rgba(255,255,255,0.1)] bg-[#0c121c] px-3 py-2.5 font-mono text-[13px] text-[#f1f5f9] placeholder-[#7c8aa0] focus-visible:border-[rgba(255,255,255,0.28)] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            />
          </div>

          {settingsMessage && (
            <p aria-live="polite" className="text-[12px] text-[#94a3b8]">
              {settingsMessage}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="submit"
              className={`min-h-[44px] flex-1 rounded-[6px] border border-[rgba(255,255,255,0.14)] bg-[#172132] px-3 py-2 text-[13px] font-semibold text-[#f1f5f9] hover:bg-[#1e2b40] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => void handleResetAdvanced()}
              className={`min-h-[44px] rounded-[6px] border border-[rgba(255,255,255,0.08)] bg-transparent px-4 py-2 text-[13px] font-medium text-[#94a3b8] hover:border-[rgba(255,255,255,0.14)] hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              Reset
            </button>
          </div>
        </form>
      )}
    </div>
  );

  return (
    <div className="pt-safe pb-safe flex min-h-dvh w-full flex-col bg-[#090d16] text-[#f1f5f9]">
      <main className="mx-auto flex w-full max-w-[440px] flex-1 flex-col px-5">
        <header className="pb-5 pt-2">
          <div className="flex items-center gap-3.5">
            <BrandMark />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h1
                  translate="no"
                  className="whitespace-nowrap pb-0.5 text-[25px] font-bold leading-[1.15] tracking-[-0.03em] text-[#f1f5f9]"
                >
                  Zero Gravity
                </h1>
                <span
                  translate="no"
                  className="instrument-well shrink-0 rounded-[6px] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums text-[#94a3b8]"
                >
                  v{LAUNCHER_VERSION}
                </span>
              </div>
              <p className="mt-0.5 whitespace-nowrap pb-0.5 text-[13px] font-medium leading-normal text-[#7c8aa0]">
                Mobile IDE for Antigravity
              </p>
            </div>
          </div>
        </header>

        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="mb-4 flex items-start gap-2.5 rounded-[10px] border border-[rgba(248,113,113,0.28)] bg-[#141016] px-3.5 py-2.5 text-[13px] leading-snug text-[#fca5a5]"
          >
            <AlertCircle
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-[#f87171]"
            />
            <p className="flex-1 break-words">{error}</p>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className={`-my-2 -mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] text-[#fca5a5] hover:bg-[rgba(248,113,113,0.12)] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_DANGER}`}
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </div>
        )}

        {screen === "booting" && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 py-14 text-[#94a3b8]">
            <Loader2
              aria-hidden="true"
              className="h-5 w-5 animate-spin text-[#94a3b8]"
            />
            <p className="font-mono text-[11px] uppercase tracking-[0.08em] text-[#7c8aa0]">
              Checking session…
            </p>
          </div>
        )}

        {screen === "welcome" && (
          <section className="flex flex-col">
            <p className="text-[14px] leading-relaxed text-[#94a3b8]">
              Self-hosted Linux IDE running inside your own GitHub Codespace.
            </p>

            <div className="instrument-card mt-4 overflow-hidden rounded-[14px]">
              <ol className="divide-y divide-[rgba(255,255,255,0.08)]">
                <li className="flex items-center gap-3 px-4 py-3">
                  <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums tracking-[0.08em] text-[#7c8aa0]">
                    01
                  </span>
                  <p className="min-w-0 text-[13px] leading-snug text-[#94a3b8]">
                    <span className="font-semibold text-[#f1f5f9]">
                      Sign in with GitHub
                    </span>
                    <span aria-hidden="true" className="mx-1.5 text-[#7c8aa0]">
                      ·
                    </span>
                    <span className="whitespace-nowrap">Device flow</span>
                  </p>
                </li>
                <li className="flex items-center gap-3 px-4 py-3">
                  <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums tracking-[0.08em] text-[#7c8aa0]">
                    02
                  </span>
                  <p className="min-w-0 text-[13px] leading-snug text-[#94a3b8]">
                    <span className="font-semibold text-[#f1f5f9]">
                      Boot a 2-core Devbox
                    </span>
                    <span aria-hidden="true" className="mx-1.5 text-[#7c8aa0]">
                      ·
                    </span>
                    <span className="whitespace-nowrap font-mono text-[12px] tabular-nums">
                      {DEFAULT_IDLE_TIMEOUT_MINUTES}m auto-stop
                    </span>
                  </p>
                </li>
                <li className="flex items-center gap-3 px-4 py-3">
                  <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums tracking-[0.08em] text-[#7c8aa0]">
                    03
                  </span>
                  <p className="min-w-0 text-[13px] leading-snug text-[#94a3b8]">
                    <span className="font-semibold text-[#f1f5f9]">
                      Sign in with Google
                    </span>
                    <span aria-hidden="true" className="mx-1.5 text-[#7c8aa0]">
                      ·
                    </span>
                    <span className="whitespace-nowrap">Inside the IDE</span>
                  </p>
                </li>
              </ol>
            </div>

            <div className="mt-4">
              <button
                type="button"
                disabled={isStartingAuth}
                onClick={() => void handleStartSignIn()}
                className={`flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#f1f5f9] px-4 py-3 text-[15px] font-semibold tracking-[-0.01em] text-[#090d16] hover:bg-[#ffffff] active:scale-[0.985] active:bg-[#dce3ec] disabled:border disabled:border-[rgba(255,255,255,0.1)] disabled:bg-[#141c2b] disabled:text-[#94a3b8] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
              >
                {isStartingAuth ? (
                  <>
                    <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                    Requesting code…
                  </>
                ) : (
                  "Sign in with GitHub"
                )}
              </button>

              <p className="mt-2.5 flex items-center justify-center gap-1.5 text-center font-mono text-[11px] text-[#7c8aa0]">
                <ShieldCheck
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 text-[#94a3b8]"
                />
                <span>Token stays on device · $0 hosting</span>
              </p>
            </div>

            <div className="mt-5 border-y border-[rgba(255,255,255,0.08)]">
              {advancedAccordion}
            </div>
          </section>
        )}

        {screen === "device" && deviceData && (
          <section className="flex flex-col">
            <h2 className="text-balance text-[20px] font-bold leading-snug tracking-[-0.025em] text-[#f1f5f9]">
              Authorize this device
            </h2>
            <p className="mt-1.5 text-[14px] leading-snug text-[#94a3b8]">
              Tap the readout below to copy your one-time code, then approve on
              GitHub.
            </p>

            <button
              type="button"
              onClick={() => void handleCopyCode()}
              aria-label={`Copy device code ${deviceData.user_code}`}
              className={`instrument-well mt-5 flex w-full flex-col items-center justify-center gap-2.5 rounded-[14px] border-[rgba(255,255,255,0.1)] px-4 py-7 text-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] hover:border-[rgba(255,255,255,0.18)] active:scale-[0.99] active:bg-[#101723] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]">
                One-time device code
              </span>
              <span
                translate="no"
                className="font-mono text-[30px] font-semibold leading-none tracking-[0.12em] tabular-nums text-[#f1f5f9] select-all"
              >
                {formatCodeDisplay(deviceData.user_code)}
              </span>
              <span
                aria-live="polite"
                className={`inline-flex items-center gap-1.5 font-mono text-[11px] font-medium ${
                  copied ? "text-[#34d399]" : "text-[#94a3b8]"
                }`}
              >
                {copied ? (
                  <>
                    <Check aria-hidden="true" className="h-3.5 w-3.5" />
                    Copied to clipboard
                  </>
                ) : (
                  <>
                    <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                    Tap to copy
                  </>
                )}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleOpenGitHubVerify()}
              className={`mt-5 flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#f1f5f9] px-4 py-3 text-[15px] font-semibold tracking-[-0.01em] text-[#090d16] hover:bg-[#ffffff] active:scale-[0.985] active:bg-[#dce3ec] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              <ExternalLink aria-hidden="true" className="h-4 w-4" />
              Open GitHub &amp; Authorize
            </button>

            <button
              type="button"
              disabled={devicePollStatus.kind === "checking"}
              onClick={handleCheckAuthNow}
              className={`instrument-card mt-2.5 flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[10px] px-4 py-2.5 text-[14px] font-semibold text-[#f1f5f9] hover:border-[rgba(255,255,255,0.16)] active:scale-[0.985] disabled:opacity-65 ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              <RefreshCw
                aria-hidden="true"
                className={`h-4 w-4 text-[#94a3b8] ${
                  devicePollStatus.kind === "checking" ? "animate-spin" : ""
                }`}
              />
              {devicePollStatus.kind === "checking"
                ? "Checking authorization…"
                : "I’ve Authorized — Check Now"}
            </button>

            <div
              aria-live="polite"
              className="instrument-well mt-4 flex items-center justify-center gap-2 rounded-[10px] px-3.5 py-2.5 text-center font-mono text-[11px] tabular-nums text-[#94a3b8]"
            >
              <Loader2
                aria-hidden="true"
                className={`h-3.5 w-3.5 shrink-0 animate-spin ${
                  devicePollStatus.kind === "network_waiting" ||
                  devicePollStatus.kind === "paused"
                    ? "text-[#fbbf24]"
                    : "text-[#94a3b8]"
                }`}
              />
              <span className="truncate">
                {devicePollStatus.kind === "network_waiting"
                  ? devicePollStatus.message
                  : devicePollStatus.kind === "paused"
                    ? NETWORK_WAITING_MESSAGE
                    : devicePollStatus.kind === "checking"
                      ? "Checking authorization…"
                      : `Polling GitHub every ${pollInterval}s…`}
              </span>
            </div>

            <button
              type="button"
              onClick={handleCancelAuth}
              className={`mt-4 flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-[rgba(255,255,255,0.08)] bg-transparent px-4 py-2.5 text-[13px] font-medium text-[#94a3b8] hover:border-[rgba(255,255,255,0.14)] hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              Cancel
            </button>

            <div className="mt-5 border-y border-[rgba(255,255,255,0.08)]">
              {advancedAccordion}
            </div>
          </section>
        )}

        {screen === "dashboard" && (
          <section className="flex flex-col">
            <div className="instrument-well flex items-center justify-between gap-2 rounded-[10px] py-1 pl-3 pr-1">
              <div className="flex min-w-0 items-center gap-2.5">
                {user?.avatar_url && !avatarFailed ? (
                  <img
                    src={user.avatar_url}
                    alt={`${user.login} avatar`}
                    width={28}
                    height={28}
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                    className="h-7 w-7 shrink-0 rounded-full border border-[rgba(255,255,255,0.1)] object-cover"
                  />
                ) : (
                  <div
                    aria-hidden="true"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[rgba(255,255,255,0.1)] bg-[#101723] text-[12px] font-semibold text-[#f1f5f9]"
                  >
                    {userInitial}
                  </div>
                )}
                <div className="min-w-0">
                  <p
                    translate="no"
                    className="truncate text-[13px] font-semibold leading-tight text-[#f1f5f9]"
                  >
                    {user?.login ? `@${user.login}` : "GitHub"}
                  </p>
                  <p className="mt-0.5 truncate font-mono text-[10px] font-medium uppercase leading-none tracking-[0.08em] text-[#7c8aa0]">
                    Codespaces
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  disabled={isRefreshing || !token}
                  onClick={() =>
                    token && void refreshDashboard(token, activeConfig.fullName)
                  }
                  aria-label="Refresh workspace status"
                  className={`flex h-11 w-11 items-center justify-center rounded-[6px] text-[#94a3b8] hover:bg-[rgba(255,255,255,0.06)] hover:text-[#f1f5f9] active:bg-[rgba(255,255,255,0.1)] disabled:opacity-50 ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
                >
                  <RefreshCw
                    aria-hidden="true"
                    className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  aria-label="Sign out"
                  className={`flex h-11 w-11 items-center justify-center rounded-[6px] text-[#94a3b8] hover:bg-[rgba(255,255,255,0.06)] hover:text-[#f1f5f9] active:bg-[rgba(255,255,255,0.1)] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
                >
                  <LogOut aria-hidden="true" className="h-4 w-4" />
                </button>
              </div>
            </div>

            <article className="instrument-card mt-4 overflow-hidden rounded-[14px]">
              <div className="flex items-center justify-between gap-3 border-b border-[rgba(255,255,255,0.08)] px-4 py-3">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 shrink-0 rounded-full ${statusMeta.dotClass}`}
                  />
                  <span
                    className={`truncate font-mono text-[11px] font-semibold uppercase tracking-[0.08em] tabular-nums ${statusMeta.textClass}`}
                  >
                    {statusMeta.label}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]">
                  {codespace ? "CODESPACE" : "DEVBOX"}
                </span>
              </div>

              <div className="px-4 py-4">
                <h2
                  translate={codespace ? "no" : undefined}
                  className="truncate pb-0.5 text-[20px] font-bold leading-snug tracking-[-0.025em] text-[#f1f5f9]"
                >
                  {workspaceHeading}
                </h2>
                <p
                  translate="no"
                  className="mt-1 truncate font-mono text-[12px] font-normal leading-normal text-[#94a3b8]"
                >
                  {codespace?.repository?.full_name || activeConfig.fullName}
                </p>
              </div>

              <div className="grid grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)_minmax(0,0.8fr)] divide-x divide-[rgba(255,255,255,0.08)] border-t border-[rgba(255,255,255,0.08)] bg-[#0c121c]">
                <div className="px-3 py-3" title={machineRawLabel}>
                  <p className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]">
                    COMPUTE
                  </p>
                  <p
                    translate="no"
                    className="mt-1 truncate whitespace-nowrap font-mono text-[12px] font-medium tabular-nums text-[#f1f5f9]"
                  >
                    {computeSpec}
                  </p>
                </div>
                <div className="px-3 py-3">
                  <p className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]">
                    AUTO-STOP
                  </p>
                  <p className="mt-1 truncate whitespace-nowrap font-mono text-[12px] font-medium tabular-nums text-[#f1f5f9]">
                    {idleMinutes}m
                  </p>
                </div>
                <div className="px-3 py-3">
                  <p className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-[#7c8aa0]">
                    PORT
                  </p>
                  <p className="mt-1 truncate whitespace-nowrap font-mono text-[12px] font-medium tabular-nums text-[#f1f5f9]">
                    :{IDE_PORT}
                  </p>
                </div>
              </div>

              {showDynamicStatusStrip && (
                <div
                  aria-live="polite"
                  className={`flex border-t px-4 text-[12px] leading-snug ${
                    isCreatingBanner
                      ? "items-start gap-2.5 border-[rgba(245,158,11,0.28)] bg-[rgba(245,158,11,0.08)] py-3 text-[#cbd5e1]"
                      : showCardErrorBanner
                        ? "items-center gap-2 border-[rgba(255,255,255,0.08)] bg-[#141016] py-2.5 text-[#fca5a5]"
                        : "items-center gap-2 border-[rgba(255,255,255,0.08)] bg-[#0c121c] py-2.5 text-[#94a3b8]"
                  }`}
                >
                  {isCreatingBanner ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[#fbbf24]"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="text-[13px] font-semibold leading-snug text-[#fef3c7]">
                          Creating your Devbox (one-time setup)
                        </p>
                        <p className="text-[12px] font-normal leading-snug text-[#cbd5e1]">
                          Usually takes 2–3 minutes the first time. Future wakes
                          take ~20–30s.
                        </p>
                      </div>
                    </>
                  ) : hasActiveProgressBanner ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 animate-spin text-[#fbbf24]"
                      />
                      <span className="font-mono text-[11px] font-medium text-[#f1f5f9]">
                        {progressBannerText}
                      </span>
                    </>
                  ) : isShuttingDownBanner ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 animate-spin text-[#38bdf8]"
                      />
                      <span className="font-medium text-[#7dd3fc]">
                        {infoNote ||
                          "Stopping workspace to pause free monthly hours…"}
                      </span>
                    </>
                  ) : showCardErrorBanner ? (
                    <>
                      <AlertCircle
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 text-[#f87171]"
                      />
                      <span>
                        Devbox entered {codespace?.state} state. Restart or
                        recreate it in GitHub Codespaces.
                      </span>
                    </>
                  ) : (
                    <span>{infoNote}</span>
                  )}
                </div>
              )}
            </article>

            <div className="mt-4 flex flex-col gap-2.5">
              <button
                type="button"
                disabled={isPrimaryCtaBusy}
                onClick={() => void handleLaunchOrOpen()}
                className={`flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[10px] px-4 py-3 text-[15px] font-semibold tracking-[-0.01em] ${
                  isPrimaryCtaBusy
                    ? "cursor-not-allowed border border-[rgba(255,255,255,0.1)] bg-[#141c2b] text-[#94a3b8]"
                    : "bg-[#f1f5f9] text-[#090d16] hover:bg-[#ffffff] active:scale-[0.985] active:bg-[#dce3ec]"
                } ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
              >
                {!isPrimaryCtaBusy &&
                  (!codespace ? (
                    <Plus aria-hidden="true" className="h-4 w-4" />
                  ) : isCodespaceRunning(codespace.state) ? (
                    <ExternalLink aria-hidden="true" className="h-4 w-4" />
                  ) : (
                    <Play aria-hidden="true" className="h-4 w-4 fill-current" />
                  ))}
                {primaryCtaLabel}
              </button>

              {isWorking && (
                <button
                  type="button"
                  onClick={handleCancelWake}
                  className={`flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-[rgba(255,255,255,0.08)] bg-[#0c121c] px-4 py-2 text-[13px] font-medium text-[#94a3b8] hover:border-[rgba(255,255,255,0.14)] hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
                >
                  Stop waiting
                </button>
              )}

              {showStopButton && (
                <button
                  type="button"
                  disabled={isStopping}
                  onClick={() => void handleStopWorkspace()}
                  className={`flex min-h-[46px] w-full items-center justify-center gap-2 whitespace-nowrap rounded-[10px] border border-[rgba(248,113,113,0.24)] bg-[#141016] px-3 py-2.5 text-[13px] font-semibold text-[#fca5a5] hover:border-[rgba(248,113,113,0.38)] hover:bg-[#1b141d] active:scale-[0.985] disabled:opacity-60 ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_DANGER}`}
                >
                  {isStopping ? (
                    <>
                      <Loader2
                        aria-hidden="true"
                        className="h-3.5 w-3.5 animate-spin"
                      />
                      Stopping workspace…
                    </>
                  ) : (
                    <>
                      <Square
                        aria-hidden="true"
                        className="h-3 w-3 shrink-0 fill-current"
                      />
                      Stop Workspace · Save Free Hours
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="mt-5 divide-y divide-[rgba(255,255,255,0.08)] border-y border-[rgba(255,255,255,0.08)]">
              <div>
                <button
                  type="button"
                  onClick={() =>
                    setSetupNotesToggle((prev) => !(prev ?? (hasLoadedDashboard && codespace === null)))
                  }
                  aria-expanded={isSetupNotesExpanded}
                  className={`flex min-h-[44px] w-full items-center justify-between py-2 text-left text-[13px] font-medium text-[#94a3b8] hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
                >
                  <span>Setup notes</span>
                  {isSetupNotesExpanded ? (
                    <ChevronUp aria-hidden="true" className="h-4 w-4 shrink-0 text-[#7c8aa0]" />
                  ) : (
                    <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-[#7c8aa0]" />
                  )}
                </button>

                {isSetupNotesExpanded && (
                  <div className="pb-3.5 text-[13px] leading-relaxed text-[#94a3b8]">
                    <p>
                      First time opening the IDE? Sign in with Google from the
                      banner inside the workspace.
                    </p>
                    <p className="mt-1.5 text-[12px] text-[#7c8aa0]">
                      If port{" "}
                      <span className="font-mono tabular-nums text-[#94a3b8]">
                        :{IDE_PORT}
                      </span>{" "}
                      is still booting right after waking, wait a few seconds and
                      refresh the page.
                    </p>
                  </div>
                )}
              </div>

              {advancedAccordion}
            </div>
          </section>
        )}

        <footer className="mt-auto pt-6">
          <nav
            aria-label="Project links"
            className="flex flex-wrap items-center justify-center gap-x-1 text-[12px] font-medium text-[#94a3b8]"
          >
            <a
              href={REPO_LINKS.github}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void handleOpenExternalLink(REPO_LINKS.github);
              }}
              className={`inline-flex min-h-[44px] items-center rounded-[6px] px-2 hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              GitHub
            </a>
            <span aria-hidden="true" className="text-[#7c8aa0]">
              ·
            </span>
            <a
              href={REPO_LINKS.releases}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void handleOpenExternalLink(REPO_LINKS.releases);
              }}
              className={`inline-flex min-h-[44px] items-center rounded-[6px] px-2 hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              Releases
            </a>
            <span aria-hidden="true" className="text-[#7c8aa0]">
              ·
            </span>
            <a
              href={REPO_LINKS.issues}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void handleOpenExternalLink(REPO_LINKS.issues);
              }}
              className={`inline-flex min-h-[44px] items-center rounded-[6px] px-2 hover:text-[#f1f5f9] ${TRANSITION_BUTTON_CLASSES} ${FOCUS_RING_LIGHT}`}
            >
              Issues
            </a>
          </nav>

          <p className="mt-0.5 whitespace-nowrap text-center font-mono text-[11px] leading-snug text-[#7c8aa0]">
            Built by @InertGold · MIT
          </p>
        </footer>
      </main>
    </div>
  );
}
