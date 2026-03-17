export interface AppConfig {
  llm?: { provider?: string; model?: string; api_key?: string; base_url?: string };
  hotkey?: string;
  command_prefix?: string;
}
