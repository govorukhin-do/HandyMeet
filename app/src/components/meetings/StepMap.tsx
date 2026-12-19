import {
  ArrowDown,
  ArrowDownFromLine,
  GitFork,
  GitMerge,
  MessageSquareText,
  EyeOff,
  PencilLine,
} from "lucide-react";
import type { Scenario, Step } from "../../flows";
import { pipelineRows, outputs, type BranchAction } from "./editor";

// At this width up to two nodes fit on one row. For a wrapping row
// or an edge skipping a level, the numbered input labels stay authoritative.
function StepLinks({
  steps,
  row,
  previous,
  ru,
}: {
  steps: Step[];
  row: number[];
  previous?: number[];
  ru: boolean;
}) {
  const position = (index: number, count: number) =>
    count === 1 ? 50 : 25 + index * 50;
  const paths = row.flatMap((node, i) => {
    const to = position(i, row.length);
    const inputs = previous
      ? steps[node].dependsOn.map((id) =>
          previous.findIndex((k) => steps[k].id === id),
        )
      : [0];
    return inputs
      .filter((index) => index >= 0)
      .map((index) => {
        const from = position(index, previous?.length ?? 1);
        return `M${from},0 C${from},14 ${to},8 ${to},21`;
      });
  });
  const simple = row.length <= 2 && (!previous || previous.length <= 2);
  return (
    <div className="hm-step-edge">
      {simple ? (
        <svg viewBox="0 0 100 22" preserveAspectRatio="none" aria-hidden>
          {paths.map((path, i) => (
            <path
              key={i}
              d={path}
              vectorEffect="non-scaling-stroke"
              stroke="currentColor"
              strokeWidth="1.5"
              fill="none"
            />
          ))}
        </svg>
      ) : (
        <ArrowDown aria-hidden size={15} />
      )}
      {row.length > 1 && <span>{ru ? "Параллельно" : "Parallel"}</span>}
    </div>
  );
}

export function StepMap({
  scenario,
  selected,
  select,
  add,
  ru,
  types,
}: {
  scenario: Scenario;
  selected: number;
  select?: (index: number) => void;
  add?: (action: BranchAction) => void;
  ru: boolean;
  types: Record<Step["kind"], string>;
}) {
  const { steps } = scenario;
  const rows = pipelineRows(scenario);
  const ends = outputs(scenario);
  const number = (key: string) => steps.findIndex((s) => s.id === key) + 1;
  const line = ru ? "Реплика" : "Utterance";
  const from = selected + 1;
  return (
    <div className="hm-step-map">
      <div className="hm-step-source">
        <MessageSquareText size={15} />
        {line} ·{" "}
        {scenario.source === "system"
          ? ru
            ? "собеседники"
            : "others"
          : scenario.source === "microphone"
            ? ru
              ? "я"
              : "me"
            : ru
              ? "все"
              : "everyone"}
      </div>
      {rows.map((row, depth) => (
        <div key={depth}>
          <StepLinks
            steps={steps}
            row={row}
            previous={rows[depth - 1]}
            ru={ru}
          />
          <div className="hm-node-row">
            {row.map((i) => {
              const step = steps[i];
              const inputs = step.dependsOn.map(number);
              const input = inputs.length
                ? (ru
                    ? inputs.length > 1
                      ? "Из шагов "
                      : "Из шага "
                    : inputs.length > 1
                      ? "From steps "
                      : "From step ") + inputs.join(" + ")
                : line;
              return (
                <button
                  key={step.id}
                  type="button"
                  className="hm-node"
                  disabled={!select}
                  title={
                    select
                      ? (ru ? "Настроить шаг " : "Configure step ") +
                        (i + 1) +
                        " · " +
                        step.name
                      : undefined
                  }
                  aria-pressed={select ? i === selected : undefined}
                  data-input={inputs.length ? inputs.join(",") : "line"}
                  onClick={() => select?.(i)}
                >
                  <span className="hm-node-name">
                    <b>{i + 1}</b>
                    <span>{step.name || types[step.kind]}</span>
                    {select && <PencilLine size={14} aria-hidden />}
                    {step.show === false && (
                      <EyeOff
                        size={14}
                        aria-label={ru ? "Не показывать" : "Hidden"}
                      />
                    )}
                  </span>
                  <small>
                    {input}
                    {step.name !== types[step.kind]
                      ? " · " + types[step.kind]
                      : ""}
                  </small>
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {add && (
        <div className="hm-step-actions">
          <button
            type="button"
            disabled={steps.length >= 32}
            onClick={() => add("next")}
            aria-label={ru ? "Следующий шаг" : "Next step"}
          >
            <ArrowDownFromLine size={17} />
            <span>
              {ru ? "Следующий шаг" : "Next step"}
              <small>
                {ru ? "Получит ответ шага " : "Output of step "}
                {from}
              </small>
            </span>
          </button>
          <button
            type="button"
            disabled={steps.length >= 32}
            onClick={() => add("parallel")}
            aria-label={ru ? "Параллельная ветка" : "Parallel branch"}
          >
            <GitFork size={17} />
            <span>
              {ru ? "Параллельная ветка" : "Parallel branch"}
              <small>
                {ru ? "Вход как у шага " : "Same input as step "}
                {from}
              </small>
            </span>
          </button>
          {ends.length > 1 && (
            <button
              type="button"
              className="hm-step-join"
              disabled={steps.length >= 32}
              onClick={() => add("join")}
              aria-label={ru ? "Объединить результаты" : "Merge results"}
            >
              <GitMerge size={17} />
              {ru ? "Объединить результаты" : "Merge results"}
              <small>{ends.map(number).join(" + ")}</small>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
