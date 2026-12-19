import type { Scenario } from "../../flows";

export function moveToBranch(s: Scenario, index: number, id: string): Scenario {
  if (!s.steps.slice(0, index).some((step) => step.id === id))
    throw new RangeError(id);
  return {
    ...s,
    steps: s.steps.map((step, i) =>
      i !== index
        ? step
        : {
            ...step,
            dependsOn: step.dependsOn.includes(id)
              ? step.dependsOn.filter((key) => key !== id)
              : [...step.dependsOn, id],
          },
    ),
  };
}

export function removeStep(s: Scenario, id: string): Scenario {
  return {
    ...s,
    steps: s.steps
      .filter((step) => step.id !== id)
      .map((step) => ({
        ...step,
        dependsOn: step.dependsOn.filter((key) => key !== id),
      })),
  };
}

export function needsExternal(s: Scenario) {
  return s.steps.some(
    (step) =>
      (step.kind === "webhook" || step.kind === "llm") && step.allowExternal,
  );
}

export type BranchAction = "next" | "parallel" | "join";

// Resolve visual rows by dependency depth, not by array order. Older/imported
// workflows may refer to steps that occur later in their saved array.
export function pipelineRows(s: Scenario): number[][] {
  const level = new Map<string, number>();
  let pending = s.steps.map((_, i) => i);
  while (pending.length) {
    const ready = pending.filter((i) =>
      s.steps[i].dependsOn.every((key) => level.has(key)),
    );
    if (!ready.length) throw new Error("Проверьте связи шагов");
    for (const i of ready) {
      const step = s.steps[i];
      level.set(
        step.id,
        Math.max(-1, ...step.dependsOn.map((k) => level.get(k)!)) + 1,
      );
    }
    pending = pending.filter((i) => !level.has(s.steps[i].id));
  }
  const rows: number[][] = [];
  s.steps.forEach((step, i) => (rows[level.get(step.id)!] ??= []).push(i));
  return rows;
}

export function outputs(s: Scenario) {
  const used = new Set(s.steps.flatMap((step) => step.dependsOn));
  return s.steps.filter((step) => !used.has(step.id)).map((step) => step.id);
}

export function appendBranch(
  s: Scenario,
  from: number,
  action: BranchAction,
  step: Scenario["steps"][number],
): Scenario {
  const selected = s.steps[from];
  if (
    !selected ||
    s.steps.length >= 32 ||
    s.steps.some((x) => x.id === step.id)
  )
    throw new RangeError(step.id);
  const dependsOn =
    action === "join"
      ? outputs(s)
      : action === "parallel"
        ? [...selected.dependsOn]
        : [selected.id];
  if (action === "join" && dependsOn.length < 2)
    throw new RangeError("Нужны две ветки");
  const added =
    action === "join"
      ? {
          id: step.id,
          name: step.name,
          kind: "combine" as const,
          dependsOn,
          show: true,
        }
      : { ...step, dependsOn };
  return { ...s, steps: [...s.steps, added] };
}
