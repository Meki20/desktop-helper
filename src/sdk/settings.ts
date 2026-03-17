import { safeInvoke } from "@/lib/tauri";

export const settings = {
  async get(moduleId: string): Promise<Record<string, unknown>> {
    return (await safeInvoke<Record<string, unknown>>("get_module_settings", { moduleId })) ?? {};
  },

  async getValue(moduleId: string, key: string): Promise<unknown> {
    const all = await this.get(moduleId);
    return all[key];
  },

  async save(moduleId: string, values: Record<string, unknown>): Promise<void> {
    await safeInvoke("save_module_settings", { moduleId, settings: values });
  },

  async set(moduleId: string, key: string, value: unknown): Promise<void> {
    const current = await this.get(moduleId);
    current[key] = value;
    await this.save(moduleId, current);
  },
};
