import { useState, useEffect, useCallback, useRef } from "react";
import { notify } from "@/sdk/notify";

interface Toast {
  id: string;
  type: "info" | "success" | "warning" | "error";
  title: string;
  message?: string;
  duration: number;
  leaving?: boolean;
}

interface Confirm {
  id: string;
  title: string;
  message: string;
}

const STYLES: Record<string, { bar: string; icon: string; iconBg: string }> = {
  info:    { bar: "bg-blue",   icon: "i",  iconBg: "bg-blue/15 text-blue" },
  success: { bar: "bg-green",  icon: "✓",  iconBg: "bg-green/15 text-green" },
  warning: { bar: "bg-yellow", icon: "!",  iconBg: "bg-yellow/15 text-yellow" },
  error:   { bar: "bg-red",    icon: "✕",  iconBg: "bg-red/15 text-red" },
};

const LEAVE_MS = 200;

export default function ToastManager() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirms, setConfirms] = useState<Confirm[]>([]);
  const timers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const removeToast = useCallback((id: string) => {
    // Mark as leaving to trigger exit animation, then remove after it plays
    setToasts((prev) =>
      prev.map((t) => (t.id === id ? { ...t, leaving: true } : t))
    );
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, LEAVE_MS);
  }, []);

  const scheduleRemove = useCallback((id: string, duration: number) => {
    const existing = timers.current.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => removeToast(id), duration);
    timers.current.set(id, timer);
  }, [removeToast]);

  useEffect(() => {
    const unsub1 = notify.onToast((toast) => {
      setToasts((prev) => {
        if (prev.some((t) => t.id === toast.id)) return prev;
        return [...prev.slice(-4), toast]; // keep max 5
      });
      const duration = toast.duration > 0 ? toast.duration : 4000;
      scheduleRemove(toast.id, duration);
    });

    const unsub2 = notify.onConfirm((id, title, message) => {
      setConfirms((prev) => [...prev, { id, title, message }]);
    });

    return () => {
      unsub1();
      unsub2();
    };
  }, [scheduleRemove]);

  // Cleanup timers on unmount
  useEffect(() => {
    const t = timers.current;
    return () => t.forEach((timer) => clearTimeout(timer));
  }, []);

  const resolveConfirm = (id: string, yes: boolean) => {
    notify.resolveConfirm(id, yes);
    setConfirms((prev) => prev.filter((c) => c.id !== id));
  };

  if (toasts.length === 0 && confirms.length === 0) return null;

  return (
    <div className="fixed bottom-3 right-3 z-[100] flex flex-col gap-1.5 w-[300px] pointer-events-none">
      {toasts.map((t) => {
        const s = STYLES[t.type] ?? STYLES.info;
        return (
          <div
            key={t.id}
            style={{
              animation: t.leaving
                ? `toastOut ${LEAVE_MS}ms ease-in forwards`
                : "toastIn 0.22s cubic-bezier(0.16, 1, 0.3, 1) forwards",
            }}
            className="rounded-xl bg-panel border border-line overflow-hidden shadow-2xl pointer-events-auto"
          >
            <div className={`h-[2px] ${s.bar}`} />
            <div className="flex items-start gap-2.5 px-3.5 py-3">
              <span className={`w-5 h-5 rounded-md flex items-center justify-center text-[10px] font-bold shrink-0 ${s.iconBg}`}>
                {s.icon}
              </span>
              <div className="flex-1 min-w-0 pt-px">
                <p className="text-[12px] font-medium text-fg leading-tight">{t.title}</p>
                {t.message && (
                  <p className="text-[11px] text-fg-2 mt-0.5 leading-relaxed whitespace-pre-line">{t.message}</p>
                )}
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

      {confirms.map((c) => (
        <div
          key={c.id}
          style={{ animation: "toastIn 0.22s cubic-bezier(0.16, 1, 0.3, 1) forwards" }}
          className="rounded-xl bg-panel border border-line overflow-hidden shadow-2xl pointer-events-auto"
        >
          <div className="h-[2px] bg-blue" />
          <div className="px-3.5 py-3">
            <p className="text-[12px] font-medium text-fg">{c.title}</p>
            <p className="text-[11px] text-fg-2 mt-0.5">{c.message}</p>
            <div className="flex gap-2 mt-3">
              <button
                onClick={() => resolveConfirm(c.id, true)}
                className="flex-1 py-1.5 text-[11px] font-semibold bg-blue hover:bg-blue-bright text-white rounded-lg transition-colors"
              >
                Confirm
              </button>
              <button
                onClick={() => resolveConfirm(c.id, false)}
                className="flex-1 py-1.5 text-[11px] font-semibold bg-card hover:bg-card-hover text-fg-2 rounded-lg transition-colors border border-line"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
