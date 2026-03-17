export interface AppEvent {
  id: string;
  eventType: string;
  source: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

export interface ClipboardEntry {
  content: string;
  content_type: string;
  matched_patterns: string[];
  timestamp: string;
}

export interface ToastMessage {
  id: string;
  type: "info" | "success" | "warning" | "error" | "confirm";
  title: string;
  message?: string;
  duration?: number;
  onConfirm?: () => void;
  onCancel?: () => void;
}
