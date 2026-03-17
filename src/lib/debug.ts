// Debug logging — active in dev builds or when localStorage.debug === '1'
// Toggle at runtime: localStorage.setItem('debug', '1') then reload

const isDebug =
  typeof window !== "undefined" &&
  (import.meta.env.DEV || localStorage.getItem("debug") === "1");

export function dbg(namespace: string, ...args: unknown[]): void {
  if (!isDebug) return;
  console.log(`[${namespace}]`, ...args);
}

export function dbgWarn(namespace: string, ...args: unknown[]): void {
  if (!isDebug) return;
  console.warn(`[${namespace}]`, ...args);
}

export function dbgError(namespace: string, ...args: unknown[]): void {
  // Always log errors regardless of debug flag
  console.error(`[${namespace}]`, ...args);
}

export { isDebug };
