import { useState, useEffect, useRef } from "react";
import type { InstalledModule, SettingDef } from "@/types/module";
import type { AppConfig } from "@/types/config";
import { settings } from "@/sdk/settings";
import { notify } from "@/sdk/notify";
import { isTauri, safeInvoke } from "@/lib/tauri";

interface Props {
  module?: InstalledModule | null;
  onClose: () => void;
  onModuleSaved?: () => void;
  onAppConfigSaved?: () => void;
}

const inputCls =
  "w-full bg-card border border-line rounded-lg px-3 py-2 text-[13px] text-fg outline-none focus:border-line-light transition-colors";

function Field({ def, value, onChange }: { id: string; def: SettingDef; value: unknown; onChange: (v: unknown) => void }) {
  if (def.type === "boolean") {
    return (
      <label className="flex items-center justify-between py-0.5">
        <span className="text-[13px] text-fg">{def.label}</span>
          <button
          onClick={() => onChange(!value)}
          className={`w-9 h-5 rounded-full transition-colors ${value ? "bg-fg-3" : "bg-line"}`}
        >
          <div className={`w-4 h-4 rounded-full bg-fg shadow-sm transition-transform ml-0.5 ${value ? "translate-x-4" : "translate-x-0"}`} />
        </button>
      </label>
    );
  }

  if (def.type === "select") {
    return (
      <label className="space-y-1.5">
        <span className="text-[13px] text-fg block">{def.label}</span>
        <select value={(value as string) ?? ""} onChange={(e) => onChange(e.target.value)} className={inputCls}>
          <option value="">Select...</option>
          {def.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
    );
  }

  const isSecret = def.type === "keychain";
  return (
    <label className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-[13px] text-fg">{def.label}</span>
        {def.required && <span className="text-[10px] text-fg-3">required</span>}
        {isSecret && <span className="text-[10px] text-fg-3">secure</span>}
      </div>
      <input
        type={isSecret ? "password" : def.type === "number" ? "number" : "text"}
        value={value != null ? String(value) : ""}
        onChange={(e) => onChange(def.type === "number" ? Number(e.target.value) : e.target.value)}
        placeholder={def.default != null ? String(def.default) : isSecret ? "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" : ""}
        className={inputCls}
      />
    </label>
  );
}


const DELETABLE_TRUST_TIERS = ["community", "local"];

export default function SettingsPanel({ module, onClose, onModuleSaved, onAppConfigSaved }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [saving, setSaving] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const [savingAppConfig, setSavingAppConfig] = useState(false);
  const installFromZipRef = useRef<(zipPath: string) => Promise<void>>(() => Promise.resolve());

  useEffect(() => {
    if (module) setValues(module.settings_values ?? {});
  }, [module]);

  useEffect(() => {
    if (!module && isTauri()) {
      safeInvoke<AppConfig>("get_app_config")
        .then((c) => setAppConfig(c ?? null))
        .catch(() => setAppConfig(null));
    }
  }, [module]);

  const installFromZip = async (zipPath: string) => {
    if (!zipPath) return;
    setInstalling(true);
    try {
      const name = await safeInvoke<string>("install_module_from_zip", { zipPath: zipPath });
      notify.success("Module installed", name ?? undefined);
      await safeInvoke("refresh_modules");
      onModuleSaved?.();
    } catch (e) {
      notify.error("Install failed", String(e));
    } finally {
      setInstalling(false);
    }
  };
  installFromZipRef.current = installFromZip;

  // Native Tauri file drop (webview-specific API so we get drops on this window)
  useEffect(() => {
    if (!isTauri() || module) return;
    let unlisten: (() => void) | undefined;
    const setup = async () => {
      const { getCurrentWebview } = await import("@tauri-apps/api/webview");
      unlisten = await getCurrentWebview().onDragDropEvent((e) => {
        const p = e.payload;
        if (p.type === "drop" && p.paths?.length) {
          const zipPath = p.paths.find((path) => path.toLowerCase().endsWith(".zip"));
          if (zipPath) installFromZipRef.current(zipPath);
          else notify.error("Not a zip file", "Drop a .zip module file.");
        }
      });
    };
    setup();
    return () => {
      unlisten?.();
    };
  }, [module]);

  const chooseZip = async () => {
    if (!isTauri()) return;
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      multiple: false,
      directory: false,
      filters: [{ name: "Zip", extensions: ["zip"] }],
    });
    const path = typeof selected === "string" ? selected : Array.isArray(selected) ? selected[0] : null;
    if (path) await installFromZip(path);
  };

  const save = async () => {
    if (!module) return;
    setSaving(true);
    try {
      await settings.save(module.manifest.id, values);
      onModuleSaved?.();
    } catch (err) {
      console.error("Save failed:", err);
      notify.error("Save failed", String(err));
    } finally {
      setSaving(false);
    }
  };

  const saveAppConfig = async () => {
    if (!isTauri()) return;
    const prefix = (appConfig?.command_prefix ?? ">").trim();
    const single = prefix.charAt(0) || ">";
    setSavingAppConfig(true);
    try {
      const current = await safeInvoke<AppConfig>("get_app_config");
      const toSave: AppConfig = { ...current, command_prefix: single };
      await safeInvoke("save_app_config", { config: toSave });
      setAppConfig((c) => (c ? { ...c, command_prefix: single } : { ...current, command_prefix: single }));
      onAppConfigSaved?.();
      notify.success("Settings saved", "Command prefix updated.");
    } catch (err) {
      notify.error("Save failed", String(err));
    } finally {
      setSavingAppConfig(false);
    }
  };

  const entries = module ? Object.entries(module.manifest.settings ?? {}) : [];
  const sortedEntries = module
    ? [...entries].sort(([ka, da], [kb, db]) => {
        // Fixed + sensible ordering:
        // 1) required first
        // 2) non-commandAlias settings before command aliases
        // 3) by label, then by key for stability
        const ra = da.required ? 0 : 1;
        const rb = db.required ? 0 : 1;
        if (ra !== rb) return ra - rb;

        const ca = ka.startsWith("commandAlias.") ? 1 : 0;
        const cb = kb.startsWith("commandAlias.") ? 1 : 0;
        if (ca !== cb) return ca - cb;

        const la = (da.label ?? "").toLowerCase();
        const lb = (db.label ?? "").toLowerCase();
        if (la !== lb) return la < lb ? -1 : 1;
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      })
    : [];

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-bg">
      <div className="flex items-center justify-between px-5 py-4 border-b border-line">
        <div className="flex items-center gap-3">
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-card text-fg-3 hover:text-fg transition-colors">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <h2 className="text-[14px] font-semibold text-fg">{module ? module.manifest.name : "Settings"}</h2>
        </div>
        {(module || (!module && appConfig != null)) && (
          <button
            onClick={module ? save : saveAppConfig}
            disabled={module ? saving : savingAppConfig}
            className="px-4 py-1.5 text-[12px] bg-card hover:bg-card-hover disabled:opacity-40 text-fg border border-line rounded-lg transition-colors"
          >
            {module ? (saving ? "Saving..." : "Save") : savingAppConfig ? "Saving..." : "Save"}
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-6">
        {!module && (
          <div className="space-y-4">
            <div className="space-y-3">
              <p className="text-[11px] font-semibold uppercase tracking-widest text-fg-3">Command prefix</p>
              <p className="text-[12px] text-fg-2 mb-1">Single symbol used in the search bar to run commands (e.g. <kbd className="px-1.5 py-0.5 bg-card rounded text-[11px] font-mono text-fg border border-line">&gt;</kbd>).</p>
              <input
                type="text"
                maxLength={1}
                value={appConfig?.command_prefix ?? ">"}
                onChange={(e) => {
                  const v = e.target.value;
                  setAppConfig((c) => (c ? { ...c, command_prefix: v || ">" } : { command_prefix: v || ">" }));
                }}
                className={inputCls + " w-12 text-center"}
                placeholder=">"
              />
            </div>
            <div className="space-y-3 pt-2 border-t border-line">
              <p className="text-[11px] font-semibold uppercase tracking-widest text-fg-3">Hotkey</p>
              <p className="text-[12px] text-fg-2">
                Toggle popup:{" "}
                <kbd className="ml-1 px-2 py-0.5 bg-card rounded text-[11px] font-mono text-fg border border-line">Ctrl+Space</kbd>
              </p>
            </div>
            {isTauri() && (
              <>
                <div className="space-y-3 pt-2 border-t border-line">
                  <p className="text-[11px] font-semibold uppercase tracking-widest text-fg-3">Install module</p>
                  <div
                    className={`border-2 border-dashed rounded-xl p-6 text-center transition-colors cursor-pointer ${dragOver ? "border-fg-3 bg-card" : "border-line bg-card/50 hover:bg-card"}`}
                    onClick={chooseZip}
                    onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                    onDragLeave={() => setDragOver(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOver(false);
                      const file = e.dataTransfer?.files?.[0];
                      if (file?.name?.toLowerCase().endsWith(".zip")) {
                        const path = (file as File & { path?: string }).path;
                        if (path) installFromZip(path);
                        else chooseZip();
                      } else {
                        notify.error("Not a zip file", "Drop a .zip module file.");
                      }
                    }}
                  >
                    {installing ? (
                      <p className="text-[13px] text-fg-2">Installing…</p>
                    ) : (
                      <>
                        <p className="text-[13px] text-fg">Drop a .zip module here</p>
                        <p className="text-[12px] text-fg-3 mt-1">or click to choose a file</p>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2 pt-2 border-t border-line">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await safeInvoke("refresh_modules");
                        onModuleSaved?.();
                      } catch (e) {
                        notify.error("Refresh failed", String(e));
                      }
                    }}
                    className="px-3 py-1.5 text-[12px] bg-card hover:bg-card-hover text-fg border border-line rounded-lg transition-colors"
                  >
                    Refresh modules
                  </button>
                  <button
                    type="button"
                    onClick={() => safeInvoke("quit_app")}
                    className="px-3 py-1.5 text-[12px] bg-card hover:bg-card-hover text-fg border border-line rounded-lg transition-colors"
                  >
                    Quit
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {module && isTauri() && (
          <div className="space-y-4 pb-4 border-b border-line">
            <p className="text-[11px] font-semibold uppercase tracking-widest text-fg-3">Module</p>
            {DELETABLE_TRUST_TIERS.includes(module.manifest.trustTier ?? "") && (
              <button
                type="button"
                onClick={async () => {
                  const ok = await notify.confirm(
                    "Delete module?",
                    `"${module.manifest.name}" will be removed. This cannot be undone.`
                  );
                  if (!ok) return;
                  try {
                    await safeInvoke("delete_module", { moduleId: module.manifest.id });
                    onModuleSaved?.();
                    onClose();
                  } catch (e) {
                    notify.error("Delete failed", String(e));
                  }
                }}
                className="px-3 py-1.5 text-[12px] bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 border border-red-500/30 rounded-lg transition-colors"
              >
                Delete module
              </button>
            )}
          </div>
        )}

        {module && entries.length > 0 && (
          <div className="space-y-4">
            {sortedEntries.map(([key, def]) => (
              <Field key={key} id={key} def={def} value={values[key]} onChange={(v) => setValues((prev) => ({ ...prev, [key]: v }))} />
            ))}
          </div>
        )}

        {module && entries.length === 0 && (
          <p className="text-[13px] text-fg-3 text-center py-16">No configurable settings.</p>
        )}

        {module && (
          <div className="pt-4 border-t border-line space-y-3">
            <p className="text-[11px] font-semibold uppercase tracking-widest text-fg-3">About</p>
            <div className="text-[12px] text-fg-2 space-y-1">
              <p><span className="text-fg-3">Version</span> <span className="text-fg">{module.manifest.version}</span></p>
              <p><span className="text-fg-3">Author</span> <span className="text-fg">{module.manifest.author || "Unknown"}</span></p>
            </div>
            {module.manifest.permissions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {module.manifest.permissions.map((p) => (
                  <span key={p} className="px-2 py-0.5 text-[10px] font-medium text-fg-3 bg-card rounded-md border border-line">{p}</span>
                ))}
              </div>
            )}
            <p className="text-[12px] text-fg-3 pt-2 leading-relaxed">{module.manifest.description}</p>
          </div>
        )}
      </div>
    </div>
  );
}
