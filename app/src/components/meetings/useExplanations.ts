import { useEffect, useRef, useState } from "react";
import { flow } from "../../flows";
import type { FlowResult } from "../../flows/types";

type Explanation =
  | { stage: "pending" | "slow" }
  | { stage: "ready" | "error"; text: string };

export type Example = {
  id: string;
  query: string;
  row?: FlowResult;
  answer: Explanation;
};
export function useExplanations(meetingId: number) {
  const [answers, setAnswers] = useState(new Map<string, Example>());
  const active = useRef(new Map<string, AbortController>());
  useEffect(() => {
    setAnswers(new Map());
    const requests = active.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [meetingId]);

  function close(id: string) {
    active.current.get(id)?.abort();
    active.current.delete(id);
    setAnswers((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  }

  function request(
    query: string,
    row?: FlowResult,
    id = crypto.randomUUID() as string,
  ) {
    if (active.current.has(id)) return;
    const controller = new AbortController();
    active.current.set(id, controller);
    const apply = (answer: Explanation) => {
      if (active.current.get(id) !== controller) return;
      if (answer.stage === "ready" || answer.stage === "error")
        active.current.delete(id);
      setAnswers((prev) => new Map(prev).set(id, { id, query, row, answer }));
    };
    apply({ stage: "pending" });
    const timer = window.setTimeout(() => apply({ stage: "slow" }), 15000);
    const clear = () => window.clearTimeout(timer);
    controller.signal.addEventListener("abort", clear, { once: true });
    const promise = row
      ? flow.explainMore(row, query, controller.signal)
      : flow.exampleForText(meetingId, query, controller.signal);
    void promise
      .then(
        (text) => apply({ stage: "ready", text }),
        (err) =>
          apply({
            stage: "error",
            text: err instanceof Error ? err.message : String(err),
          }),
      )
      .finally(clear);
  }
  return { answers, close, request };
}
