import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ChatTab,
  ExecutionModePill,
  formatSessionTitle,
  ModelEffortPill,
  PermissionApprovalCard,
  PermissionResyncBar,
} from "./ChatTab.tsx";

describe("ChatTab sticky permission approval bar", () => {
  test("renders Allow, Allow for Session, and Deny buttons plus Daemon badge for IsDaemon CommandLine payloads", () => {
    const html = renderToStaticMarkup(
      <PermissionApprovalCard
        req={{
          requestId: "perm_daemon_1",
          acpRequestId: 1,
          sessionId: "sess-1",
          acpSessionId: "acp-1",
          toolCallId: "tc_1",
          title: "run_command",
          command: "bun -e \"console.log('server')\"",
          isDaemon: true,
          toolCall: {
            toolCallId: "tc_1",
            title: "run_command",
            kind: "execute",
            status: "pending",
            rawInput: {
              CommandLine: "bun -e \"console.log('server')\"",
              IsDaemon: true,
            },
          },
          options: [
            { optionId: "opt_allow", name: "Allow once", kind: "allow_once" },
            { optionId: "opt_session", name: "Allow for session", kind: "allow_always" },
            { optionId: "opt_deny", name: "Deny", kind: "reject_once" },
          ],
          expiresAt: "",
          rawParams: null,
        }}
        onRespond={() => true}
      />
    );

    expect(html).toContain('data-testid="permission-card"');
    expect(html).toContain('data-request-id="perm_daemon_1"');
    expect(html).toContain('data-testid="permission-daemon-badge"');
    expect(html).toContain("Daemon");
    expect(html).toContain("bun -e");
    expect(html).toContain('data-testid="perm-btn-opt_allow"');
    expect(html).toContain(">Allow<");
    expect(html).toContain('data-testid="perm-btn-opt_session"');
    expect(html).toContain(">Allow for Session<");
    expect(html).toContain('data-testid="perm-btn-opt_deny"');
    expect(html).toContain(">Deny<");
  });

  test("renders fallback Deny button even when ACP options are missing or malformed", () => {
    const html = renderToStaticMarkup(
      <PermissionApprovalCard
        req={{
          requestId: "perm_empty_opts",
          acpRequestId: 2,
          sessionId: "sess-1",
          acpSessionId: "acp-1",
          toolCall: {
            title: "run_command",
            rawInput: { CommandLine: "bun -e '1'", IsDaemon: true },
          },
          options: [],
          expiresAt: "",
          rawParams: null,
        }}
        onRespond={() => true}
      />
    );

    expect(html).toContain('data-testid="perm-btn-cancelled"');
    expect(html).toContain(">Deny<");
    expect(html).toContain("bun -e");
  });

  test("renders fallback Re-sync and Cancel controls when awaiting_approval has no card", () => {
    const html = renderToStaticMarkup(
      <PermissionResyncBar syncing={false} onResync={() => {}} onCancel={() => {}} />
    );

    expect(html).toContain('data-testid="permission-resync-dock"');
    expect(html).toContain('data-testid="perm-resync-btn"');
    expect(html).toContain('data-testid="perm-fallback-cancel-btn"');
    expect(html).toContain("Re-sync");
    expect(html).toContain("Cancel");

    const syncingHtml = renderToStaticMarkup(
      <PermissionResyncBar
        syncing={true}
        error="HTTP 502 Bad Gateway"
        onResync={() => {}}
        onCancel={() => {}}
      />
    );
    expect(syncingHtml).toContain("Syncing…");
    expect(syncingHtml).toContain('data-testid="perm-resync-error"');
    expect(syncingHtml).toContain("HTTP 502 Bad Gateway");
  });

  test("deduplicates title when ACP sets title equal to the full CommandLine", () => {
    const cmd = "bun -e 'console.log(3000)'";
    const html = renderToStaticMarkup(
      <PermissionApprovalCard
        req={{
          requestId: "perm_dedupe",
          acpRequestId: "1",
          sessionId: "sess-1",
          acpSessionId: "acp-1",
          title: cmd,
          command: cmd,
          isDaemon: true,
          toolCall: { name: "run_command", kind: "execute", title: cmd },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
          expiresAt: "",
          rawParams: null,
        }}
        onRespond={() => true}
      />
    );
    expect(html).toContain(">run_command<");
    expect(html).toContain(">Daemon<");
    expect(html.split("console.log(3000)").length - 1).toBe(1);
  });

  test("formats empty or raw hex session titles as New Chat and removes native select", () => {
    expect(formatSessionTitle(null)).toBe("New Chat");
    expect(formatSessionTitle("")).toBe("New Chat");
    expect(formatSessionTitle("   ")).toBe("New Chat");
    expect(formatSessionTitle("Session a1b2c3")).toBe("New Chat");
    expect(formatSessionTitle("Session 9f0e1d2c")).toBe("New Chat");
    expect(formatSessionTitle("Fix mobile header")).toBe("Fix mobile header");

    const html = renderToStaticMarkup(<ChatTab />);
    expect(html).not.toContain("<select");
    expect(html).toContain("New Chat");
  });

  test("renders ModelEffortPill with active family/effort and omits empty effort", () => {
    const fullHtml = renderToStaticMarkup(
      <ModelEffortPill
        model={{
          id: "gemini-helium-high",
          label: "Gemini Helium (High)",
          family: "Gemini Helium",
          effort: "High",
        }}
        onClick={() => {}}
      />
    );
    expect(fullHtml).toContain('data-testid="chat-model-pill"');
    expect(fullHtml).toContain("Gemini Helium");
    expect(fullHtml).toContain("High");

    const defaultHtml = renderToStaticMarkup(
      <ModelEffortPill model={null} onClick={() => {}} />
    );
    expect(defaultHtml).toContain("Default model");
    expect(defaultHtml).not.toContain("·");
  });

  test("renders ExecutionModePill for Review, Auto, and Always Proceed modes", () => {
    expect(
      renderToStaticMarkup(<ExecutionModePill mode="default" onClick={() => {}} />)
    ).toContain(">Review<");
    expect(
      renderToStaticMarkup(<ExecutionModePill mode="auto" onClick={() => {}} />)
    ).toContain(">Auto<");
    expect(
      renderToStaticMarkup(<ExecutionModePill mode="always-proceed" onClick={() => {}} />)
    ).toContain(">Proceed<");
  });
});
