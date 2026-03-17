import { isTauri, safeInvoke } from "@/lib/tauri";
import { dbg, dbgError } from "@/lib/debug";

type ToastType = "info" | "success" | "warning" | "error";

interface Toast {
  id: string;
  type: ToastType;
  title: string;
  message?: string;
  duration: number;
}

type ToastListener = (toast: Toast) => void;
type ConfirmListener = (id: string, title: string, message: string) => void;
type ConfirmResolver = (confirmed: boolean) => void;
export type ModuleConfirmListener = (
  requestId: string,
  moduleId: string,
  title: string,
  message: string,
) => void;

const toastListeners = new Set<ToastListener>();
const confirmListeners = new Set<ConfirmListener>();
const moduleConfirmListeners = new Set<ModuleConfirmListener>();
const pendingConfirms = new Map<string, ConfirmResolver>();

let idCounter = 0;

// duration = 0 means "use whatever the notification module settings say"
function show(type: ToastType, title: string, message?: string, duration = 0): Promise<string> {
  const id = `toast-${Date.now()}-${++idCounter}`;
  const toast: Toast = { id, type, title, message, duration };

  if (isTauri()) {
    dbg("notify", `show type=${type} title="${title}" duration=${duration}`);
    safeInvoke("show_notification", { toast: JSON.stringify(toast) })
      .then(() => dbg("notify", `show_notification invoke succeeded for id=${id}`))
      .catch((e) => dbgError("notify", "show_notification invoke failed:", e));
  } else {
    // Browser / dev preview — use the in-app ToastManager overlay
    for (const listener of toastListeners) listener(toast);
  }

  return Promise.resolve(id);
}

export const notify = {
  info: (title: string, message?: string) => show("info", title, message),
  success: (title: string, message?: string) => show("success", title, message),
  warning: (title: string, message?: string) => show("warning", title, message),
  error: (title: string, message?: string) => show("error", title, message),

  confirm(title: string, message: string): Promise<boolean> {
    const id = `confirm-${++idCounter}`;
    return new Promise((resolve) => {
      pendingConfirms.set(id, resolve);
      for (const listener of confirmListeners) listener(id, title, message);
    });
  },

  resolveConfirm(id: string, confirmed: boolean) {
    const resolve = pendingConfirms.get(id);
    if (resolve) {
      resolve(confirmed);
      pendingConfirms.delete(id);
    }
  },

  onToast(listener: ToastListener): () => void {
    toastListeners.add(listener);
    return () => toastListeners.delete(listener);
  },

  onConfirm(listener: ConfirmListener): () => void {
    confirmListeners.add(listener);
    return () => confirmListeners.delete(listener);
  },

  /** Show a confirm dialog on behalf of a module; result is sent via module_confirm_response. */
  showModuleConfirm(
    requestId: string,
    moduleId: string,
    title: string,
    message: string,
  ): void {
    for (const listener of moduleConfirmListeners) {
      listener(requestId, moduleId, title, message);
    }
  },

  onModuleConfirm(listener: ModuleConfirmListener): () => void {
    moduleConfirmListeners.add(listener);
    return () => moduleConfirmListeners.delete(listener);
  },
};
