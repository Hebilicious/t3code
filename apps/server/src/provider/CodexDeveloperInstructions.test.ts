import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([
      { browser: true, device: true },
      { browser: true, device: true, delegatedChild: true },
    ])("keeps every entry within Codex's per-entry cap with tools %j", (availability) => {
      const context = buildCodexAdditionalContext(runtime, availability);

      for (const [key, entry] of Object.entries(context)) {
        // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
        const bytes = Buffer.byteLength(entry.value, "utf8");
        const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
        NodeAssert.ok(
          bytes <= limit,
          `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
        );
      }
    });
  });
});

describe("Codex orchestration context", () => {
  it("includes the child-only subagent rule only for delegated child threads", () => {
    const childRule =
      "As a subagent or child, do the work yourself. Start no subagents unless your task says to.";
    const orchestrationFor = (delegatedChild?: boolean) =>
      Object.entries(
        buildCodexAdditionalContext(
          { model: "gpt-6.1-sol" },
          {
            browser: true,
            device: false,
            ...(delegatedChild === undefined ? {} : { delegatedChild }),
          },
        ),
      )
        .filter(([key]) => key.startsWith("t3_code_orchestration_"))
        .map(([, entry]) => entry.value)
        .join("\n");

    NodeAssert.ok(!orchestrationFor().includes(childRule));
    NodeAssert.ok(!orchestrationFor(false).includes(childRule));
    NodeAssert.ok(orchestrationFor(true).includes(childRule));
  });
});
