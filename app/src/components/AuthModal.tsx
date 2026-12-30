import { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Loader2,
  LogIn,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  cancelAuthLogin,
  fetchAuthStatus,
  startAuthLogin,
  submitAuthCode,
} from "../lib/api.ts";
import { useIdeStore } from "../store/useIdeStore.ts";

function isSafeHttpsUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

type ModalPhase =
  | "checking"
  | "idle"
  | "starting"
  | "awaiting_code"
  | "submitting"
  | "verification_required"
  | "error";

export function AuthModal() {
  const open = useIdeStore((s) => s.authModalOpen);
  const setOpen = useIdeStore((s) => s.setAuthModalOpen);
  const storeAuthenticated = useIdeStore((s) => s.authenticated);
  const showToast = useIdeStore((s) => s.showToast);
  const refreshHealthAndUsage = useIdeStore((s) => s.refreshHealthAndUsage);

  const [phase, setPhase] = useState<ModalPhase>("checking");
  const [serverAuthenticated, setServerAuthenticated] = useState<boolean | null>(storeAuthenticated);
  const [loginId, setLoginId] = useState<string | null>(null);
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState("");
  const [copied, setCopied] = useState(false);
  const [verificationUrl, setVerificationUrl] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPhase("checking");
    setMessage(null);
    setVerificationUrl(null);
    setCodeInput("");
    setCopied(false);

    void fetchAuthStatus()
      .then((status) => {
        if (cancelled) return;
        setServerAuthenticated(status.authenticated);
        if (status.pendingLogin && isSafeHttpsUrl(status.pendingLogin.authUrl)) {
          setLoginId(status.pendingLogin.loginId);
          setAuthUrl(status.pendingLogin.authUrl);
          setPhase(
            status.pendingLogin.state === "submitting" ? "submitting" : "awaiting_code"
          );
        } else {
          setLoginId(null);
          setAuthUrl(null);
          setPhase("idle");
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPhase("error");
        setMessage(err instanceof Error ? err.message : "Could not check sign-in status.");
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const handleClose = () => {
    // Clear any pasted auth code from component memory immediately on close.
    // Pending login stays active up to its 5-minute TTL so users can resume
    // after switching apps/tabs to complete Google OAuth.
    setCodeInput("");
    setOpen(false);
  };

  const handleStart = async () => {
    setPhase("starting");
    setMessage(null);
    setVerificationUrl(null);
    setCodeInput("");
    setCopied(false);
    try {
      const started = await startAuthLogin();
      if (!isSafeHttpsUrl(started.authUrl)) {
        setPhase("error");
        setMessage("Received an invalid sign-in URL from the bridge.");
        return;
      }
      setLoginId(started.loginId);
      setAuthUrl(started.authUrl);
      setPhase("awaiting_code");
    } catch (err) {
      setLoginId(null);
      setAuthUrl(null);
      setPhase("error");
      setMessage(err instanceof Error ? err.message : "Failed to start Google Sign-In.");
    }
  };

  const handleCopyUrl = async () => {
    if (!authUrl) return;
    try {
      await navigator.clipboard.writeText(authUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      showToast("info", "Copy blocked by browser — tap Open Google Sign-In instead.");
    }
  };

  const handleSubmit = async () => {
    const trimmed = codeInput.trim();
    if (!loginId || !trimmed) return;
    setPhase("submitting");
    setMessage(null);
    setVerificationUrl(null);

    // Clear input immediately so the one-time code does not linger in the DOM
    setCodeInput("");

    try {
      const result = await submitAuthCode(loginId, trimmed);
      if (result.status === "authenticated") {
        setLoginId(null);
        setAuthUrl(null);
        setServerAuthenticated(true);
        showToast("ok", "Signed in to Antigravity");
        setOpen(false);
        void refreshHealthAndUsage();
        return;
      }

      if (result.status === "verification_required") {
        setLoginId(null);
        setAuthUrl(null);
        setVerificationUrl(
          isSafeHttpsUrl(result.verificationUrl) ? result.verificationUrl : null
        );
        setMessage(
          result.message ||
            "Google requires account verification before completing sign-in."
        );
        setPhase("verification_required");
        return;
      }

      setLoginId(null);
      setAuthUrl(null);
      setMessage(result.message || "Google sign-in failed. Please try again.");
      setPhase("error");
    } catch (err) {
      setLoginId(null);
      setAuthUrl(null);
      setMessage(err instanceof Error ? err.message : "Could not complete sign-in.");
      setPhase("error");
    }
  };

  const handleCancel = async () => {
    const idToCancel = loginId ?? undefined;
    setCodeInput("");
    setLoginId(null);
    setAuthUrl(null);
    setVerificationUrl(null);
    setMessage(null);
    setPhase("idle");
    try {
      await cancelAuthLogin(idToCancel);
      showToast("info", "Sign-in cancelled");
    } catch {
      // Ignore cancel failure if already expired
    }
  };

  const safeAuthUrl = isSafeHttpsUrl(authUrl) ? authUrl : null;
  const safeVerificationUrl = isSafeHttpsUrl(verificationUrl) ? verificationUrl : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-3 pb-safe"
      role="dialog"
      aria-modal="true"
      aria-label="Antigravity Google Sign-In"
      data-testid="auth-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-surface border border-line-strong shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col"
        data-testid="auth-modal"
      >
        {/* Header */}
        <div className="shrink-0 px-4 py-3 border-b border-line bg-elevated/60 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-accent/15 border border-accent/30 flex items-center justify-center shrink-0">
              <KeyRound className="w-3.5 h-3.5 text-accent" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-ink truncate">
                Antigravity Sign-In
              </h2>
              <p className="text-[10.5px] text-ink-muted truncate">
                Zero-PC Google OAuth via Devbox CLI
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            data-testid="auth-modal-close"
            className="h-8 w-8 rounded-lg bg-canvas border border-line text-ink-muted hover:text-ink flex items-center justify-center shrink-0"
            aria-label="Close sign-in modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3.5">
          {/* Status badge */}
          <div
            data-testid="auth-modal-status"
            className={`rounded-xl border px-3 py-2 flex items-center gap-2 text-[12px] ${
              serverAuthenticated
                ? "bg-ok/10 border-ok/35 text-ok"
                : "bg-warn/10 border-warn/35 text-warn"
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>
              {serverAuthenticated
                ? "Signed in on this Devbox. Re-authenticating replaces the local session."
                : serverAuthenticated === false
                  ? "Not signed in yet. Sign in once — auth persists inside ~/.gemini."
                  : "Checking authentication status…"}
            </span>
          </div>

          {phase === "checking" && (
            <div className="py-8 flex flex-col items-center justify-center gap-2 text-ink-muted text-[12.5px]">
              <Loader2 className="w-5 h-5 animate-spin text-accent" />
              <span>Checking sign-in state…</span>
            </div>
          )}

          {phase === "idle" && (
            <div className="space-y-3">
              <p className="text-[12.5px] text-ink-muted leading-relaxed">
                Runs <code className="font-mono text-ink bg-canvas px-1 py-0.5 rounded">agy login --no-browser</code>{" "}
                directly inside your private container. Your Google tokens never leave your Devbox.
              </p>

              <button
                type="button"
                onClick={() => void handleStart()}
                data-testid="auth-start-btn"
                className="w-full h-11 rounded-xl bg-accent-dim hover:bg-accent text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 transition-colors shadow-sm"
              >
                <LogIn className="w-4 h-4" />
                Start Google Sign-In
              </button>
            </div>
          )}

          {phase === "starting" && (
            <div className="py-7 flex flex-col items-center justify-center gap-2.5 text-center">
              <Loader2 className="w-6 h-6 animate-spin text-accent" />
              <p className="text-[13px] font-medium text-ink">Starting headless login…</p>
              <p className="text-[11.5px] text-ink-muted">
                Waiting for Google OAuth URL from <code className="font-mono">agy</code>.
              </p>
            </div>
          )}

          {(phase === "awaiting_code" || phase === "submitting") && (
            <div className="space-y-3.5">
              {/* Step 1 */}
              <div className="rounded-xl bg-elevated border border-line p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-accent">
                    Step 1 — Open Google
                  </span>
                  <span className="text-[10.5px] text-ink-dim">5 min TTL</span>
                </div>

                {safeAuthUrl && (
                  <a
                    href={safeAuthUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="auth-open-google-btn"
                    className="w-full h-11 rounded-xl bg-accent-dim hover:bg-accent text-white text-[13.5px] font-semibold flex items-center justify-center gap-2 transition-colors"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Open Google Sign-In
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopyUrl()}
                  data-testid="auth-copy-url-btn"
                  className="w-full h-9 rounded-lg bg-canvas border border-line hover:border-line-strong text-[12px] font-medium text-ink-muted hover:text-ink flex items-center justify-center gap-1.5"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-ok" />
                      <span className="text-ok">Copied URL</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Sign-In URL
                    </>
                  )}
                </button>
              </div>

              {/* Step 2 */}
              <div className="rounded-xl bg-elevated border border-line p-3 space-y-2.5">
                <label
                  htmlFor="agy-auth-code-input"
                  className="block text-[11px] font-semibold uppercase tracking-wide text-accent"
                >
                  Step 2 — Paste Code or Callback URL
                </label>

                <input
                  id="agy-auth-code-input"
                  type="text"
                  value={codeInput}
                  disabled={phase === "submitting"}
                  onChange={(e) => setCodeInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && codeInput.trim()) void handleSubmit();
                  }}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  autoComplete="off"
                  data-testid="auth-code-input"
                  placeholder="Paste authorization code or full URL"
                  className="w-full h-10 px-3 rounded-xl bg-canvas border border-line focus:border-accent focus:outline-none text-[12.5px] font-mono text-ink placeholder:text-ink-dim disabled:opacity-50"
                />

                <button
                  type="button"
                  disabled={phase === "submitting" || !codeInput.trim()}
                  onClick={() => void handleSubmit()}
                  data-testid="auth-submit-btn"
                  className="w-full h-10 rounded-xl bg-ok/90 hover:bg-ok text-[#032316] text-[13px] font-semibold flex items-center justify-center gap-2 disabled:opacity-45 transition-colors"
                >
                  {phase === "submitting" ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Verifying…
                    </>
                  ) : (
                    "Complete Sign-In"
                  )}
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[10.5px] text-ink-dim">
                  Closing keeps this login active for 5 min.
                </span>
                <button
                  type="button"
                  disabled={phase === "submitting"}
                  onClick={() => void handleCancel()}
                  data-testid="auth-cancel-btn"
                  className="h-8 px-3 rounded-lg bg-canvas border border-line text-[11.5px] text-ink-muted hover:text-err hover:border-err/40 disabled:opacity-40 shrink-0"
                >
                  Cancel Sign-In
                </button>
              </div>
            </div>
          )}

          {phase === "verification_required" && (
            <div
              data-testid="auth-verification-card"
              className="rounded-xl bg-warn/10 border border-warn/45 p-3.5 space-y-3"
            >
              <div className="flex items-start gap-2.5 text-warn">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div className="space-y-1 min-w-0">
                  <h3 className="text-[13px] font-semibold">Account Verification Required</h3>
                  <p className="text-[12px] leading-relaxed text-ink">
                    {message ||
                      "Google requires additional account verification before Antigravity can sign in from this environment."}
                  </p>
                </div>
              </div>

              {safeVerificationUrl && (
                <a
                  href={safeVerificationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="auth-verification-link"
                  className="w-full h-11 rounded-xl bg-warn text-[#241800] text-[13px] font-semibold flex items-center justify-center gap-2 hover:brightness-105"
                >
                  <ExternalLink className="w-4 h-4" />
                  Complete Account Verification
                </a>
              )}

              <button
                type="button"
                onClick={() => void handleStart()}
                data-testid="auth-retry-btn"
                className="w-full h-10 rounded-xl bg-elevated border border-line-strong text-[12.5px] font-medium text-ink flex items-center justify-center gap-1.5 hover:bg-hover"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Sign-In
              </button>
            </div>
          )}

          {phase === "error" && (
            <div
              data-testid="auth-error-card"
              className="rounded-xl bg-err/10 border border-err/40 p-3.5 space-y-3"
            >
              <div className="flex items-start gap-2 text-err">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <p className="text-[12px] leading-relaxed">{message || "Sign-in failed."}</p>
              </div>
              <button
                type="button"
                onClick={() => void handleStart()}
                data-testid="auth-retry-btn"
                className="w-full h-10 rounded-xl bg-elevated border border-line-strong text-[12.5px] font-medium text-ink flex items-center justify-center gap-1.5 hover:bg-hover"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Try Again
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
