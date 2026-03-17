import { isTauri, safeInvoke } from "@/lib/tauri";
import { quickLlmGateway } from "@/sdk/quickLlm";
import { notify } from "@/sdk/notify";
import { dbg, dbgError } from "@/lib/debug";
import type { CompletionRequest } from "@/sdk/llm";

let initialized = false;
const cleanups: (() => void)[] = [];

export async function initModuleRuntime() {
  if (initialized || !isTauri()) return;
  initialized = true;

  const { listen } = await import("@tauri-apps/api/event");

  // Module confirm dialogs are handled by the notification window (works when main window is closed).

  // Relay LLM requests from any module process to the Quick LLM gateway
  // and return the result (or error) to the Rust engine.
  const unsub = await listen<{
    moduleId: string;
    requestId: string;
    data: CompletionRequest;
  }>("module:llm-request", async (e) => {
    const { moduleId, requestId, data } = e.payload;
    dbg("moduleRuntime", `LLM request from '${moduleId}' (${requestId})`);

    try {
      const result = await quickLlmGateway.requestCompletion(data);
      dbg(
        "moduleRuntime",
        `LLM response for '${moduleId}':`,
        result.text.substring(0, 80)
      );
      await safeInvoke("module_llm_response", {
        requestId,
        text: result.text,
        error: null,
      });
    } catch (err) {
      dbgError("moduleRuntime", `LLM error for '${moduleId}':`, err);
      const msg = String(err);
      // Dependency-aware notification: make it explicit which module is blocked by which dependency.
      if (msg.includes("Quick LLM is disabled")) {
        notify.error(
          `${moduleId} requires Quick LLM`,
          "The Quick LLM module is disabled. Enable it in Settings to use AI features."
        );
      } else {
        notify.error(`${moduleId} failed`, msg);
      }
      await safeInvoke("module_llm_response", {
        requestId,
        text: "",
        error: String(err),
      });
    }
  });

  cleanups.push(unsub);

  dbg("moduleRuntime", "initialized — relaying module:llm-request events");
  console.log("[moduleRuntime] initialized");
}

export function destroyModuleRuntime() {
  for (const fn of cleanups) fn();
  cleanups.length = 0;
  initialized = false;
}
