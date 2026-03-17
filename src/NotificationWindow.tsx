// Notification window — pure renderer.
// NEVER calls any window API (show/hide/resize) — Rust owns the window lifecycle.
// Signals readiness to Rust after the event listener is live so queued toasts
// are not lost on first load.

import { useState, useEffect, useCallback, useRef } from "react";
import { isTauri, safeInvoke } from "@/lib/tauri";
import { dbg, dbgError } from "@/lib/debug";

if (typeof window !== "undefined") {
  const _warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].includes("IPC custom protocol failed")) return;
    _warn.apply(console, args);
  };
}

interface Toast {
  id: string;
  kind?: "toast" | "rich";
  moduleId?: string;
  type: "info" | "success" | "warning" | "error";
  title: string;
  message?: string;
  duration: number;
  sticky?: boolean;
  blocks?: unknown;
  actions?: unknown;
  updated?: boolean;
  leaving?: boolean;
}

/** Module-requested confirm (Yes/No); shown in notification window so it works when main window is closed. */
interface ModuleConfirm {
  requestId: string;
  moduleId: string;
  title: string;
  message: string;
}

interface NotifSettings {
  position: string;
  duration: number;
  maxVisible: number;
  opacity: number;
}

const SETTING_DEFAULTS: NotifSettings = {
  position: "bottom-right",
  duration: 5000,
  maxVisible: 5,
  opacity: 95,
};

const STYLES: Record<string, { bar: string; icon: string; iconBg: string }> = {
  info:    { bar: "bg-blue",   icon: "i", iconBg: "bg-blue/15 text-blue" },
  success: { bar: "bg-green",  icon: "✓", iconBg: "bg-green/15 text-green" },
  warning: { bar: "bg-yellow", icon: "!", iconBg: "bg-yellow/15 text-yellow" },
  error:   { bar: "bg-red",    icon: "✕", iconBg: "bg-red/15 text-red" },
};

const LEAVE_MS = 180;

export default function NotificationWindow() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirms, setConfirms] = useState<ModuleConfirm[]>([]);
  const [cfg, setCfg] = useState<NotifSettings>(SETTING_DEFAULTS);
  const timers    = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const remaining = useRef<Map<string, number>>(new Map());
  const startedAt = useRef<Map<string, number>>(new Map());
  // Only hide after at least one toast or confirm has been shown
  const hasShownSomething = useRef(false);

  useEffect(() => {
    document.documentElement.setAttribute("data-window", "notifications");
  }, []);

  // Load notification module settings once on mount
  useEffect(() => {
    if (!isTauri()) return;
    safeInvoke<Record<string, unknown>>("get_module_settings", { moduleId: "notifications" })
      .then((saved) => {
        if (!saved) return;
        setCfg({
          position: (saved.position as string) || SETTING_DEFAULTS.position,
          duration: Math.max((saved.duration as number) || SETTING_DEFAULTS.duration, 500),
          maxVisible: (saved.maxVisible as number) || SETTING_DEFAULTS.maxVisible,
          opacity: (saved.opacity as number) ?? SETTING_DEFAULTS.opacity,
        });
      })
      .catch(() => {});
  }, []);

  const removeToast = useCallback((id: string) => {
    const existing = timers.current.get(id);
    if (existing) { clearTimeout(existing); timers.current.delete(id); }
    remaining.current.delete(id);
    startedAt.current.delete(id);
    setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), LEAVE_MS);
  }, []);

  const scheduleRemoval = useCallback((id: string, ms: number) => {
    const existing = timers.current.get(id);
    if (existing) clearTimeout(existing);
    startedAt.current.set(id, Date.now());
    remaining.current.set(id, ms);
    const t = setTimeout(() => removeToast(id), ms);
    timers.current.set(id, t);
  }, [removeToast]);

  const pauseToast = useCallback((id: string) => {
    const existing = timers.current.get(id);
    if (!existing) return;
    clearTimeout(existing);
    timers.current.delete(id);
    const elapsed = Date.now() - (startedAt.current.get(id) ?? Date.now());
    const rem = Math.max(0, (remaining.current.get(id) ?? 0) - elapsed);
    remaining.current.set(id, rem);
  }, []);

  const resumeToast = useCallback((id: string) => {
    const rem = remaining.current.get(id);
    if (rem == null || rem <= 0) { removeToast(id); return; }
    scheduleRemoval(id, rem);
  }, [removeToast, scheduleRemoval]);

  const renderRichBlocks = (blocks: unknown) => {
    if (!Array.isArray(blocks)) return null;
    return (
      <div className="mt-2 space-y-2">
        {blocks.map((b, i) => {
          if (!b || typeof b !== "object") return null;
          const anyB = b as Record<string, unknown>;
          const type = anyB.type;
          if (type === "text") {
            const text = typeof anyB.text === "string" ? anyB.text : "";
            return (
              <p
                key={i}
                className="text-[11px] text-fg-2 leading-relaxed whitespace-pre-line select-text cursor-text"
              >
                {text}
              </p>
            );
          }
          if (type === "list") {
            const items = Array.isArray(anyB.items) ? (anyB.items as unknown[]) : [];
            return (
              <ul key={i} className="text-[11px] text-fg-2 leading-relaxed space-y-1">
                {items.slice(0, 20).map((it, j) => (
                  <li key={j} className="whitespace-pre-line select-text cursor-text">
                    • {typeof it === "string" ? it : JSON.stringify(it)}
                  </li>
                ))}
              </ul>
            );
          }
          if (type === "table") {
            const headers = Array.isArray(anyB.headers) ? (anyB.headers as unknown[]) : [];
            const rows = Array.isArray(anyB.rows) ? (anyB.rows as unknown[]) : [];
            return (
              <div key={i} className="border border-line rounded-lg overflow-hidden">
                <table className="w-full text-[10px]">
                  <thead className="bg-card">
                    <tr>
                      {headers.slice(0, 6).map((h, j) => (
                        <th key={j} className="text-left font-semibold text-fg px-2 py-1.5">
                          {typeof h === "string" ? h : JSON.stringify(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 10).map((r, j) => {
                      const cols = Array.isArray(r) ? (r as unknown[]) : [];
                      return (
                        <tr key={j} className="border-t border-line">
                          {cols.slice(0, 6).map((c, k) => (
                            <td
                              key={k}
                              className="text-fg-2 px-2 py-1.5 align-top whitespace-pre-line"
                            >
                              {typeof c === "string" ? c : JSON.stringify(c)}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          }
          if (type === "rows") {
            const items = Array.isArray(anyB.items) ? (anyB.items as unknown[]) : [];
            const moduleId = typeof anyB.moduleId === "string" ? anyB.moduleId : undefined;
            return (
              <div key={i} className="mt-1 space-y-1.5">
                {items.slice(0, 20).map((it, j) => {
                  if (!it || typeof it !== "object") return null;
                  const row = it as Record<string, unknown>;
                  const text = typeof row.text === "string" ? row.text : "";
                  const action = (row.action && typeof row.action === "object") ? (row.action as Record<string, unknown>) : null;
                  const actionId = action && typeof action.id === "string" ? action.id : "";
                  const label = action && typeof action.label === "string" ? action.label : "Action";
                  const variant = action && typeof action.variant === "string" ? action.variant : "secondary";
                  const payload = action ? action.payload : null;
                  const cls =
                    variant === "primary"
                      ? "py-1.5 px-2 text-[11px] font-semibold bg-blue hover:opacity-90 text-white rounded-lg transition-colors"
                      : "py-1.5 px-2 text-[11px] font-semibold bg-card hover:bg-card-hover text-fg-2 rounded-lg transition-colors border border-line";
                  return (
                    <div key={j} className="flex items-center gap-2">
                      <div className="flex-1 min-w-0 text-[11px] text-fg-2 leading-relaxed whitespace-pre-line select-text cursor-text">
                        {text}
                      </div>
                      {moduleId && actionId ? (
                        <button
                          className={cls}
                          onClick={() => {
                            safeInvoke("module_ui_action", {
                              moduleId,
                              toastId: (typeof row.toastId === "string" ? row.toastId : ""),
                              actionId,
                              payload: payload ?? null,
                            }).catch(() => {});
                          }}
                        >
                          {label}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          }
          return null;
        })}
      </div>
    );
  };

  const renderRichActions = (toast: Toast) => {
    const actions = toast.actions;
    if (!Array.isArray(actions)) return null;
    const moduleId = toast.moduleId;
    if (!moduleId) return null;
    return (
      <div className="flex flex-wrap gap-2 mt-3">
        {actions.slice(0, 10).map((a, i) => {
          if (!a || typeof a !== "object") return null;
          const anyA = a as Record<string, unknown>;
          const id = typeof anyA.id === "string" ? anyA.id : "";
          const label = typeof anyA.label === "string" ? anyA.label : id;
          const variant = typeof anyA.variant === "string" ? anyA.variant : "primary";
          const payload = anyA.payload;
          const cls =
            variant === "secondary"
              ? "py-1.5 px-2 text-[11px] font-semibold bg-card hover:bg-card-hover text-fg-2 rounded-lg transition-colors border border-line"
              : "py-1.5 px-2 text-[11px] font-semibold bg-blue hover:opacity-90 text-white rounded-lg transition-colors";
          return (
            <button
              key={i}
              className={cls}
              onClick={() => {
                safeInvoke("module_ui_action", {
                  moduleId,
                  toastId: toast.id,
                  actionId: id,
                  payload: payload ?? null,
                }).catch(() => {});
              }}
            >
              {label}
            </button>
          );
        })}
      </div>
    );
  };

  // When all toasts and confirms are gone (and at least one was shown), tell Rust to hide the window
  useEffect(() => {
    if (toasts.length === 0 && confirms.length === 0 && hasShownSomething.current) {
      safeInvoke("notif_hide").catch(() => {});
    }
  }, [toasts, confirms]);

  // Resolve a module confirm and remove it from the list
  const resolveModuleConfirm = useCallback((requestId: string, confirmed: boolean) => {
    safeInvoke("module_confirm_response", { requestId, confirmed }).catch(() => {});
    setConfirms((prev) => prev.filter((c) => c.requestId !== requestId));
  }, []);

  // Set up notify:show and module:confirm-request listeners, then signal Rust that we're ready.
  useEffect(() => {
    if (!isTauri()) return;
    let unlistenShow: (() => void) | null = null;
    let unlistenConfirm: (() => void) | null = null;
    let cancelled = false;

    (async () => {
      const { listen } = await import("@tauri-apps/api/event");
      if (cancelled) return;

      unlistenShow = await listen<string>("notify:show", (e) => {
        dbg("NotifWindow", "notify:show event received, payload type:", typeof e.payload);
        let toast: Toast;
        try {
          toast = typeof e.payload === "string" ? JSON.parse(e.payload) : (e.payload as Toast);
        } catch (err) {
          dbgError("NotifWindow", "failed to parse toast payload:", e.payload, err);
          return;
        }
        if (!toast?.id || !toast?.title) {
          dbgError("NotifWindow", "toast missing id or title:", toast);
          return;
        }
        dbg("NotifWindow", "adding toast:", toast.id, toast.type, toast.title, "duration:", toast.duration);

        // duration=0 means "use module settings default"
        const duration = toast.duration > 0 ? toast.duration : cfg.duration;
        toast = { ...toast, duration };

        setToasts((prev) => {
          hasShownSomething.current = true;
          const idx = prev.findIndex((t) => t.id === toast.id);
          if (idx >= 0) {
            const next = [...prev];
            next[idx] = { ...next[idx], ...toast, updated: true, leaving: false };
            return next;
          }
          return [...prev, { ...toast, updated: false }].slice(-cfg.maxVisible);
        });

        if (toast.sticky !== true) {
          scheduleRemoval(toast.id, duration);
        }
      });

      unlistenConfirm = await listen<{
        requestId: string;
        moduleId: string;
        title: string;
        message: string;
      }>("module:confirm-request", (e) => {
        const { requestId, moduleId, title, message } = e.payload;
        dbg("NotifWindow", "module:confirm-request", requestId, moduleId);
        hasShownSomething.current = true;
        setConfirms((prev) => {
          if (prev.some((c) => c.requestId === requestId)) return prev;
          return [...prev, { requestId, moduleId, title, message: message ?? "" }];
        });
      });

      if (cancelled) {
        unlistenShow?.();
        unlistenConfirm?.();
        unlistenShow = null;
        unlistenConfirm = null;
        return;
      }

      // Signal Rust that our listener is live — this flushes any queued toasts
      dbg("NotifWindow", "signalling notif_ready");
      await safeInvoke("notif_ready");
      dbg("NotifWindow", "notif_ready done");
    })();

    return () => {
      cancelled = true;
      unlistenShow?.();
      unlistenConfirm?.();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removeToast, scheduleRemoval]);

  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((timer) => clearTimeout(timer));
  }, []);

  const isTop = cfg.position.startsWith("top");

  return (
    <div
      className={`h-full flex flex-col ${isTop ? "justify-start" : "justify-end"} gap-2 p-3 pointer-events-none`}
      style={{ opacity: cfg.opacity / 100 }}
    >
      {confirms.map((c) => (
        <div
          key={c.requestId}
          style={{ animation: "toastIn 0.22s cubic-bezier(0.16, 1, 0.3, 1) forwards" }}
          className="rounded-xl bg-panel border border-line overflow-hidden shadow-2xl pointer-events-auto"
        >
          <div className="h-[2px] bg-blue" />
          <div className="flex items-start gap-2.5 px-3.5 py-3">
            <span className="w-5 h-5 rounded-md flex items-center justify-center text-[10px] font-bold shrink-0 bg-blue/15 text-blue">
              ?
            </span>
            <div className="flex-1 min-w-0 pt-px">
              <p className="text-[12px] font-medium text-fg leading-tight select-text cursor-text">{c.title}</p>
              {c.message && (
                <p className="text-[11px] text-fg-2 mt-0.5 leading-relaxed whitespace-pre-line select-text cursor-text">
                  {c.message}
                </p>
              )}
              <div className="flex gap-2 mt-3">
                <button
                  onClick={() => resolveModuleConfirm(c.requestId, true)}
                  className="flex-1 py-1.5 text-[11px] font-semibold bg-blue hover:opacity-90 text-white rounded-lg transition-colors"
                >
                  Yes
                </button>
                <button
                  onClick={() => resolveModuleConfirm(c.requestId, false)}
                  className="flex-1 py-1.5 text-[11px] font-semibold bg-card hover:bg-card-hover text-fg-2 rounded-lg transition-colors border border-line"
                >
                  No
                </button>
              </div>
            </div>
          </div>
        </div>
      ))}
      {toasts.map((t) => {
        const s = STYLES[t.type] ?? STYLES.info;
        const isRich = t.kind === "rich";
        return (
          <div
            key={t.id}
            onMouseEnter={() => pauseToast(t.id)}
            onMouseLeave={() => resumeToast(t.id)}
            style={{
              animation: t.leaving
                ? `toastOut ${LEAVE_MS}ms ease-in forwards`
                : (t.updated ? "none" : "toastIn 0.22s cubic-bezier(0.16, 1, 0.3, 1) forwards"),
            }}
            className="rounded-xl bg-panel border border-line overflow-hidden shadow-2xl pointer-events-auto"
          >
            <div className={`h-[2px] ${s.bar}`} />
            <div className="flex items-start gap-2.5 px-3.5 py-3">
              <span className={`w-5 h-5 rounded-md flex items-center justify-center text-[10px] font-bold shrink-0 ${s.iconBg}`}>
                {s.icon}
              </span>
              <div className="flex-1 min-w-0 pt-px">
                <p className="text-[12px] font-medium text-fg leading-tight select-text cursor-text">{t.title}</p>
                {t.message && (
                  <p className="text-[11px] text-fg-2 mt-0.5 leading-relaxed whitespace-pre-line select-text cursor-text">
                    {t.message}
                  </p>
                )}
                {isRich && renderRichBlocks(t.blocks)}
                {isRich && renderRichActions(t)}
              </div>
              <button
                onClick={() => removeToast(t.id)}
                className="text-fg-3 hover:text-fg transition-colors shrink-0 pt-0.5"
              >
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
