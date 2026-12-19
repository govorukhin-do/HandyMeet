export const modes = ["hybrid", "cloud", "local"] as const;
export type RecognitionMode = (typeof modes)[number];
export const preferenceKey = "handymeet.assistant";
export const summaryKey = "handymeet.summary-mode";
export function summaryMode() {
  const saved = localStorage.getItem(summaryKey);
  return saved === "cloud" || saved === "ask" ? saved : "local";
}
export const refineKey = "handymeet.refine-audio";
export function modeFromStorage(raw: string | null): RecognitionMode {
  if (raw === null || raw === "subscription" || raw === "hybrid")
    return "hybrid";
  return raw === "cloud" ? "cloud" : "local";
}
export const defaultMode = () =>
  modeFromStorage(localStorage.getItem(preferenceKey));
export function meetingMode(id: number) {
  const saved = window.sessionStorage?.getItem(preferenceKey + "." + id);
  return saved ? modeFromStorage(saved) : defaultMode();
}
export function rememberMode(id: number, mode: RecognitionMode) {
  window.sessionStorage?.setItem(preferenceKey + "." + id, mode);
}
export type PickerState =
  | { tag: "loading"; mode: null }
  | { tag: "closed" | "open"; mode: RecognitionMode }
  | { tag: "error"; mode: RecognitionMode | null; message: string }
  | { tag: "confirm" | "saving"; mode: RecognitionMode; next: RecognitionMode };
export type PickerEvent =
  | { type: "choose" | "ready"; mode: RecognitionMode }
  | { type: "open" | "close" | "cancel" | "approve" | "retry" }
  | { type: "failure"; message: string };
export function pickerTransition(s: PickerState, e: PickerEvent): PickerState {
  switch (e.type) {
    case "ready":
      return { tag: "closed", mode: e.mode };
    case "failure":
      return { tag: "error", mode: s.mode, message: e.message };
    case "retry":
      return s.tag === "error" && !s.mode ? { tag: "loading", mode: null } : s;
    case "open":
      return s.mode && s.tag !== "saving" ? { tag: "open", mode: s.mode } : s;
    case "close":
      return s.mode && s.tag !== "saving" ? { tag: "closed", mode: s.mode } : s;
    case "cancel":
      return s.tag === "confirm" ? { tag: "open", mode: s.mode } : s;
    case "approve":
      return s.tag === "confirm" ? { ...s, tag: "saving" } : s;
    case "choose":
      if (s.tag !== "open") return s;
      if (s.mode === e.mode) return { tag: "closed", mode: s.mode };
      return {
        tag:
          e.mode !== "local" && (s.mode === "local" || e.mode === "cloud")
            ? "confirm"
            : "saving",
        mode: s.mode,
        next: e.mode,
      };
  }
}

type LookupPhase =
  | "queued"
  | "running"
  | "answered"
  | "failed"
  | "cancelled"
  | "skipped";
type LookupEvent = "start" | "success" | "cancel" | "failure" | "skip";
const transitions: Record<
  LookupPhase,
  Partial<Record<LookupEvent, LookupPhase>>
> = {
  queued: {
    start: "running",
    cancel: "cancelled",
    skip: "skipped",
    failure: "failed",
  },
  running: {
    success: "answered",
    cancel: "cancelled",
    failure: "failed",
    skip: "skipped",
  },
  answered: {},
  failed: {},
  cancelled: {},
  skipped: {},
};
export function lookupTransition(
  phase: LookupPhase,
  event: LookupEvent,
): LookupPhase {
  return transitions[phase][event] ?? phase;
}
export class Lookup {
  phase: LookupPhase = "queued";
  send(event: LookupEvent) {
    this.phase = lookupTransition(this.phase, event);
    return this.phase;
  }
}
export function termKey(term: string) {
  return term.trim().replace(/\s+/gu, " ").toLowerCase().replace(/ё/gu, "е");
}
