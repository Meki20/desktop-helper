import { isTauri } from "@/lib/tauri";

type EventHandler = (payload: Record<string, unknown>) => void | Promise<void>;

const listeners = new Map<string, Set<EventHandler>>();

export function on(eventType: string, handler: EventHandler): () => void {
  if (!listeners.has(eventType)) {
    listeners.set(eventType, new Set());

    if (isTauri()) {
      import("@tauri-apps/api/event").then(({ listen }) => {
        listen(eventType, (event) => {
          const handlers = listeners.get(eventType);
          if (handlers) {
            for (const h of handlers) {
              try {
                h(event.payload as Record<string, unknown>);
              } catch (err) {
                console.error(`Event handler error for ${eventType}:`, err);
              }
            }
          }
        });
      });
    }
  }

  listeners.get(eventType)!.add(handler);

  return () => {
    listeners.get(eventType)?.delete(handler);
  };
}

export async function emit(
  eventType: string,
  payload: Record<string, unknown> = {},
  source: string = "frontend"
): Promise<void> {
  if (!isTauri()) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("emit_event", { eventType, source, payload });
}

export const eventBus = { on, emit };
