import { useState, useEffect, useCallback } from "react";
import { safeInvoke, safeListen } from "@/lib/tauri";
import type { ClipboardEntry } from "@/types/events";

export function useClipboard() {
  const [history, setHistory] = useState<ClipboardEntry[]>([]);

  const refresh = useCallback(async () => {
    try {
      const result = await safeInvoke<ClipboardEntry[]>("get_clipboard_history");
      setHistory(result ?? []);
    } catch (err) {
      console.error("Failed to load clipboard history:", err);
    }
  }, []);

  useEffect(() => {
    refresh();
    const cleanup = safeListen("clipboard:change", () => refresh());
    return () => { cleanup.then((fn) => fn()); };
  }, [refresh]);

  return { history, refresh };
}
