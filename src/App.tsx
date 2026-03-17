import { useState, useEffect, useCallback, useRef } from "react";
import { isTauri, safeHideWindow, safeListen, safeInvoke } from "@/lib/tauri";
import CommandBar from "@/shell/CommandBar";
import ModuleGrid from "@/shell/ModuleGrid";
import WorkflowStrip from "@/shell/WorkflowStrip";
import ToastManager from "@/shell/ToastManager";
import SettingsPanel from "@/settings/SettingsPanel";
import { useModules } from "@/hooks/useModules";
import { initModuleRuntime } from "@/runtime/moduleRuntime";
import { notify } from "@/sdk/notify";
import type { InstalledModule, ActiveWorkflow } from "@/types/module";
import type { AppConfig } from "@/types/config";

const WIN_W       = 520;
const COLLAPSED_H = 310;
const EXPANDED_H  = 620;
const Y_SHIFT     = 155;   // px the window moves up when expanding
const ANIM_MS     = 300;

function easeInOutCubic(t: number) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

async function animateWindow(direction: "expand" | "collapse"): Promise<void> {
  if (!isTauri()) return;

  const [{ getCurrentWindow }, { LogicalSize, LogicalPosition }] = await Promise.all([
    import("@tauri-apps/api/window"),
    import("@tauri-apps/api/dpi"),
  ]);

  const win = getCurrentWindow();

  // Capture current position in logical pixels
  const [physPos, sf] = await Promise.all([win.outerPosition(), win.scaleFactor()]);
  const startX = physPos.x / sf;
  const startY = physPos.y / sf;

  const fromH = direction === "expand" ? COLLAPSED_H : EXPANDED_H;
  const toH   = direction === "expand" ? EXPANDED_H  : COLLAPSED_H;
  const toY   = direction === "expand" ? startY - Y_SHIFT : startY + Y_SHIFT;

  const t0 = performance.now();

  return new Promise((resolve) => {
    const tick = (now: number) => {
      const t      = Math.min((now - t0) / ANIM_MS, 1);
      const eased  = easeInOutCubic(t);
      const height = Math.round(fromH + (toH - fromH) * eased);
      const y      = Math.round(startY + (toY - startY) * eased);

      win.setSize(new LogicalSize(WIN_W, height));
      win.setPosition(new LogicalPosition(startX, y));

      if (t < 1) {
        requestAnimationFrame(tick);
      } else {
        resolve();
      }
    };
    requestAnimationFrame(tick);
  });
}

export default function App() {
  const { modules, loading, refresh } = useModules();
  const [workflows, setWorkflows] = useState<ActiveWorkflow[]>([]);
  const [settingsTarget, setSettingsTarget] = useState<InstalledModule | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  const animatingRef = useRef(false);

  const refreshAppConfig = useCallback(async () => {
    if (!isTauri()) return;
    try {
      const c = await safeInvoke<AppConfig>("get_app_config");
      setAppConfig(c ?? null);
    } catch {
      setAppConfig(null);
    }
  }, []);

  useEffect(() => {
    refreshAppConfig();
  }, [refreshAppConfig]);

  useEffect(() => {
    if (animatingRef.current) return;
    animatingRef.current = true;

    if (showSettings) {
      // Show settings content first, then expand
      setSettingsMounted(true);
      animateWindow("expand").finally(() => { animatingRef.current = false; });
    } else {
      // Show main page first, then collapse
      setSettingsMounted(false);
      animateWindow("collapse").finally(() => { animatingRef.current = false; });
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings]);

  const closeSettings = useCallback(() => {
    setShowSettings(false);
    setSettingsTarget(null);
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (showSettings) closeSettings();
        else safeHideWindow();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [showSettings, closeSettings]);

  useEffect(() => {
    const cleanup = safeListen("popup-opened", () => {});
    return () => { cleanup.then((fn) => fn()); };
  }, []);

  useEffect(() => { initModuleRuntime(); }, []);

  const handleModuleClick    = useCallback((m: InstalledModule) => { console.log("Module clicked:", m.manifest.id); }, []);
  const handleModuleSettings = useCallback((m: InstalledModule) => { setSettingsTarget(m); setShowSettings(true); }, []);
  const handleCommand        = useCallback(async (cmd: string) => {
    const raw = (cmd || "").trim();
    if (!raw) return;
    const [alias, ...rest] = raw.split(/\s+/);
    const args = rest.join(" ").trim();
    try {
      await safeInvoke("invoke_command", { alias, args });
    } catch (err) {
      notify.error("Command failed", String(err));
    }
  }, []);

  return (
    <div className="h-full flex flex-col bg-bg overflow-hidden">
      {/* Draggable title area */}
      <div className="h-3 shrink-0" data-tauri-drag-region />

      {/* Command bar */}
      <div className="px-4">
        <CommandBar
          modules={modules}
          onModuleSelect={handleModuleClick}
          onCommand={handleCommand}
          commandPrefix={appConfig?.command_prefix ?? ">"}
        />
      </div>

      {/* Workflow strip */}
      <WorkflowStrip
        workflows={workflows}
        onCancel={(id) => setWorkflows((p) => p.filter((w) => w.id !== id))}
        onExpand={(id) => console.log("Expand:", id)}
      />

      {/* Main content */}
      {loading ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="w-5 h-5 border-2 border-line border-t-fg-3 rounded-full animate-spin" />
        </div>
      ) : (
        <ModuleGrid
          modules={modules}
          onModuleClick={handleModuleClick}
          onModuleSettings={handleModuleSettings}
          onModuleSaved={() => refresh()}
        />
      )}

      {/* Footer */}
      <div className="shrink-0 flex items-center justify-between px-6 py-3">
        <span className="text-[11px] text-fg-3">
          {modules.length} module{modules.length !== 1 ? "s" : ""}
        </span>
        <div className="flex items-center gap-4">
          <button
            onClick={() => { setSettingsTarget(null); setShowSettings(true); }}
            className="text-[11px] text-fg-3 hover:text-fg transition-colors"
          >
            Settings
          </button>
          <span className="text-[11px] text-fg-3/40">v0.1.0</span>
        </div>
      </div>

      {settingsMounted && (
        <SettingsPanel
          module={settingsTarget}
          onClose={closeSettings}
          onModuleSaved={() => { refresh(); }}
          onAppConfigSaved={refreshAppConfig}
        />
      )}
      <ToastManager />
    </div>
  );
}
