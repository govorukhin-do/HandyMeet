import { useEffect, useSyncExternalStore } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { invoke } from "@tauri-apps/api/core";
import { events } from "@/bindings";
import { createFlow } from "./engine.ts";
import { meetingMode } from "./recognition.ts";

export type {
  Step,
  Scenario,
  FlowResult,
  Line,
  Config,
  HintStyle,
  State,
} from "./types.ts";
export {
  defaultScenarios,
  validateScenario,
  cloneScenario,
  isBuiltIn,
  isHintScenario,
} from "./types.ts";
export { defaultDictionary, glossary } from "./glossary.ts";

const STORAGE_KEY = "handymeet.flows.v1";
export const flow = createFlow({
  mode: meetingMode,
  recheck: (line, manual, context) =>
    invoke<string>("meeting_recheck_audio", {
      meetingId: line.meeting_id,
      utteranceId: line.id,
      manual,
      context,
    }),
  detect: (text) => invoke<string[]>("detect_terms", { text }),
  request: async (url, body, allowExternal, timeoutMs, signal, preview) => {
    if (signal?.aborted) throw Error("Отменено");
    const requestId = signal ? crypto.randomUUID() : undefined;
    const cancel = () =>
      void invoke<void>("flow_cancel_request", { requestId }).catch(
        console.error,
      );
    signal?.addEventListener("abort", cancel, { once: true });
    let off: (() => void) | undefined;
    try {
      if (preview && requestId) {
        off = await getCurrentWebviewWindow()
          .listen<{ requestId: string; text: string }>(
            "hint-preview",
            ({ payload }) => {
              if (payload.requestId === requestId && !signal?.aborted)
                preview(payload.text);
            },
          )
          .catch(() => undefined);
      }
      if (signal?.aborted) throw Error("Отменено");
      return await invoke<string>("flow_request", {
        url,
        body,
        allowExternal,
        timeoutMs,
        requestId,
      });
    } finally {
      off?.();
      signal?.removeEventListener("abort", cancel);
    }
  },
  append: (meetingId, entry) =>
    invoke<void>("flow_append", { meetingId, entry }),
  read: (meetingId) => invoke<string>("flow_read", { meetingId }),
  load: () => localStorage.getItem(STORAGE_KEY) ?? "",
  save: (text) => localStorage.setItem(STORAGE_KEY, text),
});

export function useFlows() {
  return useSyncExternalStore(flow.subscribe, flow.getSnapshot);
}

/** Keep this mounted once at the app root, including when sent to the tray. */
export function useFlowBridge() {
  useEffect(() => {
    let active = true;
    const stop = events.meetingUtteranceEvent.listen(({ payload }) => {
      if (active) void flow.receive(payload.utterance).catch(flow.report);
    });
    void stop.catch(flow.report);
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten()).catch(flow.report);
    };
  }, []);
}
