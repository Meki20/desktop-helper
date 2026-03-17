export interface TriggerDef {
  type: string;
  pattern?: string;
  contentType?: string;
  event?: string;
  hotkey?: string;
  cron?: string;
}

export interface SettingDef {
  type: "string" | "number" | "boolean" | "path" | "select" | "keychain";
  label: string;
  required?: boolean;
  default?: unknown;
  options?: { label: string; value: string }[];
  keychainKey?: string;
}

export interface WidgetDef {
  size: "1x1" | "2x1" | "1x2" | "2x2";
  refreshInterval?: number;
}

export interface CommandDef {
  id: string;
  name: string;
  description?: string;
  defaultAlias: string;
}

export interface ModuleManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  homepage: string;
  triggers: TriggerDef[];
  permissions: string[];
  settings: Record<string, SettingDef>;
  commands?: CommandDef[];
  widget?: WidgetDef;
  trustTier: "official" | "verified" | "community" | "local";
}

export interface InstalledModule {
  manifest: ModuleManifest;
  path: string;
  enabled: boolean;
  settings_values: Record<string, unknown>;
}

export interface WorkflowStep {
  id: string;
  label: string;
  status: "pending" | "running" | "completed" | "failed";
}

export interface ActiveWorkflow {
  id: string;
  moduleId: string;
  name: string;
  steps: WorkflowStep[];
  currentStep: number;
  startedAt: string;
}
