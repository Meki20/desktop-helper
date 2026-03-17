import type { InstalledModule } from "@/types/module";
import { isTauri, safeInvoke } from "@/lib/tauri";
import { notify } from "@/sdk/notify";

interface Props {
  modules: InstalledModule[];
  onModuleClick: (module: InstalledModule) => void;
  onModuleSettings: (module: InstalledModule) => void;
  onModuleSaved?: () => void | Promise<void>;
}

const TRUST: Record<string, { label: string; cls: string }> = {
  official:  { label: "Official",  cls: "text-fg-3" },
  verified:  { label: "Verified",  cls: "text-fg-3" },
  community: { label: "Community", cls: "text-fg-3" },
  local:     { label: "Local",     cls: "text-fg-3" },
};

export default function ModuleGrid({ modules, onModuleClick, onModuleSettings, onModuleSaved }: Props) {
  if (modules.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-5 px-8">
        <div className="w-14 h-14 rounded-2xl bg-card border border-line flex items-center justify-center">
          <svg className="w-6 h-6 text-fg-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
          </svg>
        </div>
        <div className="text-center space-y-1">
          <p className="text-sm text-fg font-medium">No modules yet</p>
          <p className="text-xs text-fg-3 leading-relaxed max-w-[220px]">
            Drop modules into the modules folder or install from the registry.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3">
      <p className="text-[10px] uppercase tracking-widest text-fg-3 mb-3 px-1">
        Modules
      </p>
      <div className="grid grid-cols-2 gap-2">
        {modules.map((m) => {
          const trust = TRUST[m.manifest.trustTier] ?? TRUST.local;

          return (
            <div
              key={m.manifest.id}
              role="button"
              tabIndex={0}
              onClick={() => onModuleClick(m)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") onModuleClick(m); }}
              className="group flex flex-col gap-2 px-3 py-3 rounded-lg bg-card border border-line hover:border-line-light hover:bg-card-hover transition-all cursor-pointer relative"
            >
              {/* Top row: icon + enable toggle + settings button (above overlay when disabled) */}
              <div className="relative z-10 flex items-center justify-between gap-2">
                <div className="w-7 h-7 rounded-md bg-bg border border-line flex items-center justify-center text-fg-3 text-[11px] shrink-0">
                  {m.manifest.name.charAt(0)}
                </div>
                <div className="flex items-center gap-1 min-w-0">
                  {isTauri() && (
                    <button
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          await safeInvoke("set_module_enabled", {
                            moduleId: m.manifest.id,
                            enabled: !m.enabled,
                          });
                          await onModuleSaved?.();
                        } catch (err) {
                          notify.error("Failed to update", String(err));
                        }
                      }}
                      className={`shrink-0 w-8 h-4 rounded-full transition-colors ${m.enabled ? "bg-fg-3" : "bg-line"}`}
                      title={m.enabled ? "Disable" : "Enable"}
                    >
                      <div
                        className={`w-3.5 h-3.5 rounded-full bg-fg shadow-sm transition-transform ${m.enabled ? "translate-x-4 ml-0.5" : "translate-x-0.5"}`}
                      />
                    </button>
                  )}
                  <button
                    onClick={(e) => { e.stopPropagation(); onModuleSettings(m); }}
                    className={`p-1 rounded-md hover:bg-bg text-fg-3 hover:text-fg transition-all shrink-0 ${m.enabled ? "opacity-0 group-hover:opacity-100" : "opacity-100"}`}
                    title="Settings"
                  >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 011.37.49l1.296 2.247a1.125 1.125 0 01-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 010 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 01-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 01-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 01-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 01-1.369-.49l-1.297-2.247a1.125 1.125 0 01.26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 010-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 01-.26-1.43l1.297-2.247a1.125 1.125 0 011.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28z" />
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  </svg>
                </button>
                </div>
              </div>

              {/* Name + trust */}
              <div>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-[12px] font-semibold text-fg leading-snug truncate">
                    {m.manifest.name}
                  </span>
                  <span className={`text-[9px] shrink-0 ${trust.cls}`}>
                    {trust.label}
                  </span>
                </div>
                {/* Description — up to 2 lines then ellipsis */}
                <p
                  className="text-[10px] text-fg-3 mt-0.5 leading-relaxed"
                  style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}
                >
                  {m.manifest.description}
                </p>
              </div>

              {!m.enabled && (
                <div className="absolute inset-0 bg-bg/70 rounded-lg flex items-center justify-center">
                  <span className="text-xs text-fg-3">Disabled</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
