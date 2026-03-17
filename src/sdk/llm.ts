import { safeInvoke } from "@/lib/tauri";

export interface LLMConfig {
  provider: "ollama" | "openai" | "anthropic" | "gemini";
  model: string;
  apiKey?: string;
  baseUrl?: string;
}

export interface CompletionRequest {
  prompt: string;
  systemPrompt?: string;
  maxTokens?: number;
  temperature?: number;
  /** Whether to enable chain-of-thought thinking. Set by Quick LLM gateway. */
  thinking?: boolean;
  /** Model override for this request. Set by Quick LLM gateway from module settings. */
  model?: string;
}

export interface CompletionResponse {
  text: string;
  model: string;
  tokensUsed?: number;
}

let currentConfig: LLMConfig = {
  provider: "ollama",
  model: "llama3",
  baseUrl: "http://localhost:11434",
};

let loaded = false;

async function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    const appConfig = await safeInvoke<{
      llm: { provider: string; model: string; api_key: string; base_url: string };
    }>("get_app_config");
    if (appConfig?.llm) {
      currentConfig = {
        provider: (appConfig.llm.provider || "ollama") as LLMConfig["provider"],
        model: appConfig.llm.model || "llama3",
        apiKey: appConfig.llm.api_key || undefined,
        baseUrl: appConfig.llm.base_url || "http://localhost:11434",
      };
    }
  } catch {
    // use defaults
  }
}

async function persistLLMConfig(config: LLMConfig) {
  await safeInvoke("save_llm_config", {
    llm: {
      provider: config.provider,
      model: config.model,
      api_key: config.apiKey ?? "",
      base_url: config.baseUrl ?? "",
    },
  });
}

async function completeOllama(req: CompletionRequest): Promise<CompletionResponse> {
  const thinkingEnabled = req.thinking === true;

  const messages: { role: string; content: string }[] = [];
  if (req.systemPrompt) messages.push({ role: "system", content: req.systemPrompt });
  messages.push({ role: "user", content: req.prompt });

  const model = req.model ?? currentConfig.model;
  const body: Record<string, unknown> = {
    model,
    messages,
    stream: false,
    // Ollama ≥0.7 honours `think` at the request level for Qwen3/DeepSeek-R1.
    think: thinkingEnabled,
    options: {
      // When thinking is off the model answers directly, so 500 tokens is fine.
      // When thinking is on, the reasoning phase alone can use 1000+ tokens
      // before the actual answer starts — use a generous limit.
      num_predict: thinkingEnabled ? Math.max(req.maxTokens ?? 500, 2048) : (req.maxTokens ?? 500),
      temperature: req.temperature ?? 0.7,
    },
  };

  const response = await fetch(`${currentConfig.baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Ollama error ${response.status}: ${err}`);
  }

  const data = await response.json();
  let text: string = data.message?.content ?? "";

  // Strip any <think>…</think> blocks that slip through (older Ollama versions
  // embed them in the content field rather than the separate `thinking` field).
  text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

  return { text, model: data.model ?? model };
}

async function completeOpenAI(req: CompletionRequest): Promise<CompletionResponse> {
  const messages = [];
  if (req.systemPrompt) messages.push({ role: "system", content: req.systemPrompt });
  messages.push({ role: "user", content: req.prompt });

  const model = req.model ?? currentConfig.model;
  const response = await fetch(
    `${currentConfig.baseUrl ?? "https://api.openai.com"}/v1/chat/completions`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${currentConfig.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: req.maxTokens ?? 500,
        temperature: req.temperature ?? 0.7,
      }),
    }
  );
  const data = await response.json();
  return {
    text: data.choices[0].message.content,
    model: data.model ?? model,
    tokensUsed: data.usage?.total_tokens,
  };
}

async function completeAnthropic(req: CompletionRequest): Promise<CompletionResponse> {
  const model = req.model ?? currentConfig.model;
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": currentConfig.apiKey!,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify({
      model,
      max_tokens: req.maxTokens ?? 500,
      system: req.systemPrompt,
      messages: [{ role: "user", content: req.prompt }],
    }),
  });
  const data = await response.json();
  return {
    text: data.content[0].text,
    model: data.model ?? model,
    tokensUsed: data.usage?.input_tokens + data.usage?.output_tokens,
  };
}

async function completeGemini(req: CompletionRequest): Promise<CompletionResponse> {
  const model = req.model ?? currentConfig.model;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${currentConfig.apiKey}`;
  const parts = [];
  if (req.systemPrompt) parts.push({ text: req.systemPrompt + "\n\n" });
  parts.push({ text: req.prompt });

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        maxOutputTokens: req.maxTokens ?? 500,
        temperature: req.temperature ?? 0.7,
      },
    }),
  });
  const data = await response.json();
  return { text: data.candidates[0].content.parts[0].text, model: data.model ?? model };
}

const providerMap: Record<string, (req: CompletionRequest) => Promise<CompletionResponse>> = {
  ollama: completeOllama,
  openai: completeOpenAI,
  anthropic: completeAnthropic,
  gemini: completeGemini,
};

export const llm = {
  async loadConfig(): Promise<LLMConfig> {
    await ensureLoaded();
    return { ...currentConfig };
  },

  configure(config: Partial<LLMConfig>) {
    currentConfig = { ...currentConfig, ...config };
  },

  async save(config: Partial<LLMConfig>): Promise<void> {
    currentConfig = { ...currentConfig, ...config };
    await persistLLMConfig(currentConfig);
  },

  getConfig(): LLMConfig {
    return { ...currentConfig };
  },

  /**
   * Raw completion: no Quick LLM gate. Only the Quick LLM gateway should call this.
   */
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    await ensureLoaded();
    const handler = providerMap[currentConfig.provider];
    if (!handler) throw new Error(`Unknown LLM provider: ${currentConfig.provider}`);
    return handler(req);
  },
};
