import { describe, expect, test } from "bun:test";
import {
  classifyPermissionActions,
  deriveChatTitle,
  deriveSessionView,
  isGenericChatTitle,
  mergePendingPermissions,
  normalizePermissionRequest,
} from "./events.ts";
import type { BridgeEvent } from "../types.ts";

describe("defensive permission payload parsing and state derivation", () => {
  test("parses IsDaemon CommandLine permission payload and enriches from prior tool_call", () => {
    const events: BridgeEvent[] = [
      {
        event_id: 1,
        session_id: "sess-1",
        type: "tool_call",
        created_at: 1000,
        payload: {
          update: {
            toolCallId: "tc_1",
            title: "run_command",
            kind: "execute",
            status: "pending",
            rawInput: {
              CommandLine: "bun -e \"console.log('hi')\"",
              IsDaemon: true,
            },
          },
        },
      },
      {
        event_id: 2,
        session_id: "sess-1",
        type: "session/request_permission",
        created_at: 1001,
        payload: {
          requestId: "perm_1",
          sessionId: "sess-1",
          toolCall: { toolCallId: "tc_1" },
          options: [
            { optionId: "allow_1", name: "Allow once", kind: "allow_once" },
            { optionId: "allow_all", name: "Allow for session", kind: "allow_always" },
            { optionId: "deny_1", name: "Deny", kind: "reject_once" },
          ],
        },
      },
    ];

    const view = deriveSessionView(events);
    expect(view.pendingPermissions.length).toBe(1);
    const req = view.pendingPermissions[0]!;
    expect(req.requestId).toBe("perm_1");
    expect(req.command).toBe("bun -e \"console.log('hi')\"");
    expect(req.isDaemon).toBe(true);
    expect(req.title).toBe("run_command");

    const buttons = classifyPermissionActions(req.options);
    expect(buttons.map((b) => [b.label, b.optionId, b.kind])).toEqual([
      ["Allow", "allow_1", "allow_once"],
      ["Allow for Session", "allow_all", "allow_always"],
      ["Deny", "deny_1", "reject_once"],
    ]);
  });

  test("handles variant option shapes, snake_case fields, JSON-string rawInput, and missing options", () => {
    const variant = normalizePermissionRequest({
      request_id: "perm_var",
      tool_call: {
        id: "tc_2",
        name: "shell",
        rawInput: JSON.stringify({ command: "npm run dev", isDaemon: true }),
      },
      options: [
        { id: "yes", label: "Approve", action: "allow" },
        { id: "no", label: "Reject", action: "deny" },
      ],
    });
    expect(variant).not.toBeNull();
    expect(variant?.requestId).toBe("perm_var");
    expect(variant?.command).toBe("npm run dev");
    expect(variant?.isDaemon).toBe(true);
    expect(classifyPermissionActions(variant?.options).map((b) => b.label)).toEqual([
      "Allow",
      "Deny",
    ]);

    // Missing options still yields a tappable Deny escape hatch
    const noOpts = normalizePermissionRequest({
      requestId: "perm_empty",
      toolCall: { title: "run_command" },
    });
    expect(noOpts?.options).toEqual([]);
    expect(classifyPermissionActions(noOpts?.options)).toEqual([
      { optionId: "cancelled", label: "Deny", kind: "reject_once" },
    ]);
  });

  test("clears pending permissions on permission_resolved, turn_complete, and turn_error", () => {
    const baseEvents: BridgeEvent[] = [
      {
        event_id: 1,
        session_id: "sess-1",
        type: "session/request_permission",
        created_at: 1000,
        payload: {
          requestId: "perm_x",
          sessionId: "sess-1",
          toolCall: { rawInput: { CommandLine: "sleep 10", IsDaemon: true } },
          options: [{ optionId: "allow_1", name: "Allow", kind: "allow_once" }],
        },
      },
    ];

    expect(deriveSessionView(baseEvents).pendingPermissions.length).toBe(1);

    const afterCancel = deriveSessionView([
      ...baseEvents,
      {
        event_id: 2,
        session_id: "sess-1",
        type: "permission_resolved",
        created_at: 1001,
        payload: {
          requestId: "perm_x",
          outcome: { outcome: "cancelled" },
          reason: "cancel",
        },
      },
    ]);
    expect(afterCancel.pendingPermissions).toEqual([]);
    expect(afterCancel.resolvedPermissionIds).toEqual(["perm_x"]);

    const afterError = deriveSessionView([
      ...baseEvents,
      {
        event_id: 2,
        session_id: "sess-1",
        type: "turn_error",
        created_at: 1001,
        payload: { message: "Cancelled" },
      },
    ]);
    expect(afterError.pendingPermissions).toEqual([]);

    const afterComplete = deriveSessionView([
      ...baseEvents,
      {
        event_id: 2,
        session_id: "sess-1",
        type: "turn_complete",
        created_at: 1001,
        payload: { stopReason: "cancelled" },
      },
    ]);
    expect(afterComplete.pendingPermissions).toEqual([]);
  });

  test("mergePendingPermissions excludes resolved requests and prefers richer payloads", () => {
    const derived = [
      normalizePermissionRequest({
        requestId: "perm_1",
        toolCall: { toolCallId: "tc_1" },
        options: [{ optionId: "allow_1", name: "Allow", kind: "allow_once" }],
      })!,
    ];
    const snapshot = [
      normalizePermissionRequest({
        requestId: "perm_1",
        title: "run_command",
        command: "bun -e '1'",
        isDaemon: true,
        options: [
          { optionId: "allow_1", name: "Allow", kind: "allow_once" },
          { optionId: "deny_1", name: "Deny", kind: "reject_once" },
        ],
      })!,
      normalizePermissionRequest({
        requestId: "perm_resolved",
        command: "old",
        options: [],
      })!,
    ];

    const merged = mergePendingPermissions(derived, snapshot, ["perm_resolved"]);
    expect(merged.length).toBe(1);
    expect(merged[0]?.command).toBe("bun -e '1'");
    expect(merged[0]?.isDaemon).toBe(true);
    expect(merged[0]?.options.length).toBe(2);
  });

  test("regression: reused requestId after bridge restart is NOT suppressed by earlier permission_resolved", () => {
    const bunCmd = "bun -e '\nconst server = Bun.serve({ port: 3000 });\n'";
    const events: BridgeEvent[] = [
      {
        event_id: 100,
        session_id: "2b467c20-1178-46b8-95d7-3cf9014b5c7d",
        type: "session/request_permission",
        created_at: 1000,
        payload: {
          requestId: "perm_2b467c20_1",
          sessionId: "2b467c20-1178-46b8-95d7-3cf9014b5c7d",
          toolCall: { title: "old" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        },
      },
      {
        event_id: 101,
        session_id: "2b467c20-1178-46b8-95d7-3cf9014b5c7d",
        type: "permission_resolved",
        created_at: 1001,
        payload: {
          requestId: "perm_2b467c20_1",
          outcome: { outcome: "selected", optionId: "allow" },
          reason: "user",
        },
      },
      {
        event_id: 362,
        session_id: "2b467c20-1178-46b8-95d7-3cf9014b5c7d",
        type: "session/request_permission",
        created_at: 2000,
        payload: {
          requestId: "perm_2b467c20_1",
          acpRequestId: "1",
          sessionId: "2b467c20-1178-46b8-95d7-3cf9014b5c7d",
          title: bunCmd,
          command: bunCmd,
          isDaemon: true,
          toolCall: {
            toolCallId: "call_1",
            name: "run_command",
            kind: "execute",
            status: "pending",
            title: bunCmd,
            rawInput: { CommandLine: bunCmd, IsDaemon: true },
          },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        },
      },
    ];

    const view = deriveSessionView(events);
    expect(view.pendingPermissions.length).toBe(1);
    expect(view.pendingPermissions[0]?.requestId).toBe("perm_2b467c20_1");
    expect(view.pendingPermissions[0]?.isDaemon).toBe(true);
    expect(view.resolvedPermissionIds).toEqual([]);
  });

  test("isGenericChatTitle and deriveChatTitle handle empty, hex, and long prompts", () => {
    expect(isGenericChatTitle(null)).toBe(true);
    expect(isGenericChatTitle("New Chat")).toBe(true);
    expect(isGenericChatTitle("Session 12ab34cd")).toBe(true);
    expect(isGenericChatTitle("PeakFit Gym")).toBe(false);

    expect(deriveChatTitle("   Build   PeakFit   landing page\nextra line")).toBe(
      "Build PeakFit landing page"
    );
    const longTitle = deriveChatTitle(
      "Refactor the dev server process manager to prefer bun static server over python3"
    );
    expect(longTitle.endsWith("…")).toBe(true);
    expect(longTitle.length).toBeLessThanOrEqual(38);
  });
});
