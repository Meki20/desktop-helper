import { safeInvoke } from "@/lib/tauri";
import { llm } from "@/sdk/llm";
import type { CompletionRequest, CompletionResponse } from "@/sdk/llm";

const QUICK_LLM_MODULE_ID = "quick-llm";

/**
 * Single gateway for all LLM usage. All AI requests must go through this.
 * If Quick LLM module is disabled, requests are rejected.
 */
export const quickLlmGateway = {
  /**
   * Request an LLM completion via the Quick LLM module.
   * Fails if Quick LLM is disabled or not installed.
   */
  async requestCompletion(req: CompletionRequest): Promise<CompletionResponse> {
    const enabled = await safeInvoke<boolean>("is_module_enabled", {
      moduleId: QUICK_LLM_MODULE_ID,
    });
    if (!enabled) {
      throw new Error(
        "Quick LLM is disabled. Enable the Quick LLM module in Settings to use AI features (e.g. Translate)."
      );
    }

    const settings = await safeInvoke<Record<string, unknown>>("get_module_settings", {
      moduleId: QUICK_LLM_MODULE_ID,
    });
    const model =
      settings?.model && typeof settings.model === "string" && settings.model.trim()
        ? settings.model.trim()
        : undefined;
    const thinking = settings?.thinking === true;

    return llm.complete({
      ...req,
      ...(model != null && { model }),
      thinking,
    });
  },
};
