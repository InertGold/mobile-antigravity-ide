import { lazy, Suspense, useEffect, useMemo } from "react";
import { Code2, GitCompareArrows, KeyRound, MessageSquareText } from "lucide-react";
import { ChatTab } from "./components/ChatTab.tsx";
import { CodeTab } from "./components/CodeTab.tsx";
import { DeleteProjectModal } from "./components/DeleteProjectModal.tsx";
import { DiffsPreviewTab } from "./components/DiffsPreviewTab.tsx";
import { GitSheet } from "./components/GitSheet.tsx";
import { NewProjectModal } from "./components/NewProjectModal.tsx";
import { TopBar } from "./components/TopBar.tsx";
import {
  deriveSessionView,
  mergePendingPermissions,
  normalizeToRelativePath,
} from "./lib/events.ts";
import { useIdeStore } from "./store/useIdeStore.ts";
import type { TabId } from "./types.ts";

// Lazy-load secondary sheets/modals so initial gzipped bundle stays well below 250 kB
const ProcessSheet = lazy(() =>
  import("./components/ProcessSheet.tsx").then((m) => ({ default: m.ProcessSheet }))
);
const ConfigSheet = lazy(() =>
  import("./components/ConfigSheet.tsx").then((m) => ({ default: m.ConfigSheet }))
);
const AuthModal = lazy(() =>
  import("./components/AuthModal.tsx").then((m) => ({ default: m.AuthModal }))
);
const ArtifactViewer = lazy(() =>
  import("./components/ArtifactViewer.tsx").then((m) => ({ default: m.ArtifactViewer }))
);

export function App() {
  const activeTab = useIdeStore((s) => s.activeTab);
  const setActiveTab = useIdeStore((s) => s.setActiveTab);
  const bootstrap = useIdeStore((s) => s.bootstrap);
  const disconnectWs = useIdeStore((s) => s.disconnectWs);
  const refreshProcesses = useIdeStore((s) => s.refreshProcesses);
  const processSheetOpen = useIdeStore((s) => s.processSheetOpen);
  const configSheetOpen = useIdeStore((s) => s.configSheetOpen);
  const artifactsOpen = useIdeStore((s) => s.artifactsOpen);
  const authModalOpen = useIdeStore((s) => s.authModalOpen);
  const setAuthModalOpen = useIdeStore((s) => s.setAuthModalOpen);
  const bridgeReachable = useIdeStore((s) => s.bridgeReachable);
  const authenticated = useIdeStore((s) => s.authenticated);
  const events = useIdeStore((s) => s.events);
  const serverPendingPermissions = useIdeStore((s) => s.serverPendingPermissions);
  const serverPendingAuthoritative = useIdeStore((s) => s.serverPendingAuthoritative);
  const projects = useIdeStore((s) => s.projects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const gitStatus = useIdeStore((s) => s.gitStatus);
  const resolvedDiffKeys = useIdeStore((s) => s.resolvedDiffKeys);
  const fileDirty = useIdeStore((s) => s.fileDirty);
  const toast = useIdeStore((s) => s.toast);

  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  useEffect(() => {
    void bootstrap();
    return () => {
      disconnectWs();
    };
  }, [bootstrap, disconnectWs]);

  // Lightweight background poll for live dev server count & RAM in TopBar
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshProcesses();
      }
    }, 6000);
    return () => window.clearInterval(timer);
  }, [refreshProcesses]);

  const { pendingCount, diffCount } = useMemo(() => {
    const view = deriveSessionView(events);
    const mergedPending = serverPendingAuthoritative
      ? serverPendingPermissions
      : mergePendingPermissions(
          view.pendingPermissions,
          serverPendingPermissions,
          view.resolvedPermissionIds
        );
    const activeAcp = view.diffs.filter((d) => !resolvedDiffKeys[d.id]);
    const acpPaths = new Set(
      activeAcp.map((d) => normalizeToRelativePath(d.path, activeProject?.path ?? null))
    );
    const gitCount =
      activeProject && gitStatus?.initialized
        ? gitStatus.unstaged.filter(
            (f) =>
              !resolvedDiffKeys[`git:${activeProject.id}:${f.path}`] &&
              !acpPaths.has(f.path)
          ).length
        : 0;
    return {
      pendingCount: mergedPending.length,
      diffCount: activeAcp.length + gitCount,
    };
  }, [
    events,
    serverPendingAuthoritative,
    serverPendingPermissions,
    resolvedDiffKeys,
    activeProject,
    gitStatus,
  ]);

  const tabs: Array<{ id: TabId; label: string; icon: typeof MessageSquareText; badge?: number; dot?: "warn" }> = [
    {
      id: "chat",
      label: "Chat",
      icon: MessageSquareText,
      badge: pendingCount > 0 ? pendingCount : undefined,
    },
    {
      id: "code",
      label: "Code",
      icon: Code2,
      dot: fileDirty ? "warn" : undefined,
    },
    {
      id: "diffs",
      label: "Diffs",
      icon: GitCompareArrows,
      badge: diffCount > 0 ? diffCount : undefined,
    },
  ];

  return (
    <div className="flex flex-col h-[100dvh] w-full max-w-full overflow-hidden bg-canvas text-ink">
      <TopBar />

      {bridgeReachable && authenticated === false && (
        <button
          type="button"
          onClick={() => setAuthModalOpen(true)}
          data-testid="auth-signin-banner"
          className="shrink-0 w-full px-3 py-1.5 bg-warn/15 hover:bg-warn/20 border-b border-warn/35 text-warn text-[11.5px] font-medium flex items-center justify-center gap-1.5 transition-colors"
        >
          <KeyRound className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            Antigravity not signed in — Tap to sign in on this device
          </span>
        </button>
      )}

      <main className="flex-1 min-h-0 w-full overflow-hidden relative isolate">
        <div className={activeTab === "chat" ? "h-full w-full" : "hidden"}>
          <ChatTab />
        </div>
        <div className={activeTab === "code" ? "h-full w-full" : "hidden"}>
          <CodeTab />
        </div>
        <div className={activeTab === "diffs" ? "h-full w-full" : "hidden"}>
          <DiffsPreviewTab />
        </div>

        {/* Transient top banner toast (never covers Code symbol bar or Chat composer) */}
        {toast && (
          <div
            role="status"
            data-testid="top-toast-banner"
            className={`pointer-events-none fixed left-1/2 -translate-x-1/2 top-[54px] z-50 max-w-[92vw] px-3.5 py-2 rounded-xl text-[12px] font-medium shadow-xl border ${
              toast.kind === "ok"
                ? "bg-elevated border-ok/40 text-ok"
                : toast.kind === "err"
                  ? "bg-elevated border-err/40 text-err"
                  : "bg-elevated border-line-strong text-ink"
            }`}
          >
            {toast.message}
          </div>
        )}
      </main>

      {/* Bottom 3-Tab Thumb Navigation */}
      <nav
        aria-label="Primary navigation"
        className="pb-safe shrink-0 bg-surface border-t border-line z-30"
      >
        <div className="h-14 grid grid-cols-3">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? "text-accent" : "text-ink-muted hover:text-ink"
                }`}
              >
                {active && (
                  <span className="absolute top-0 left-1/2 -translate-x-1/2 h-[2px] w-10 rounded-b-full bg-accent" />
                )}
                <div className="relative">
                  <Icon className="w-[19px] h-[19px]" />
                  {typeof tab.badge === "number" && (
                    <span
                      className={`absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold flex items-center justify-center leading-none ${
                        tab.id === "chat"
                          ? "bg-warn text-[#1f1600]"
                          : "bg-accent text-[#041427]"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                  {tab.dot === "warn" && (
                    <span className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-warn" />
                  )}
                </div>
                <span className="text-[11px] font-medium leading-none">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <NewProjectModal />
      <DeleteProjectModal />
      <GitSheet />
      {processSheetOpen && (
        <Suspense fallback={null}>
          <ProcessSheet />
        </Suspense>
      )}
      {configSheetOpen && (
        <Suspense fallback={null}>
          <ConfigSheet />
        </Suspense>
      )}
      {artifactsOpen && (
        <Suspense fallback={null}>
          <ArtifactViewer />
        </Suspense>
      )}
      {authModalOpen && (
        <Suspense fallback={null}>
          <AuthModal />
        </Suspense>
      )}
    </div>
  );
}
