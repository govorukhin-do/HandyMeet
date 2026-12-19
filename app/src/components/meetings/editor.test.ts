import assert from "node:assert/strict";
import test from "node:test";
import {
  appendBranch,
  pipelineRows,
  outputs,
  moveToBranch,
  removeStep,
  needsExternal,
} from "./editor.ts";
import type { Scenario } from "../../flows";

const parallel: Scenario = {
  id: "1",
  name: "Parallel",
  source: "system",
  steps: [
    { id: "a", name: "Glossary", kind: "glossary", dependsOn: [] },
    {
      id: "b",
      name: "Agent",
      kind: "llm",
      dependsOn: [],
      allowExternal: true,
      url: "https://example.org",
    },
    { id: "c", name: "Result", kind: "combine", dependsOn: ["a", "b"] },
  ],
};
test("join after branches and change of routing do not mutate the saved scenario", () => {
  const changed = moveToBranch(parallel, 1, "a");
  assert.deepEqual(changed.steps[1].dependsOn, ["a"]);
  assert.deepEqual(moveToBranch(changed, 1, "a").steps[1].dependsOn, []);
  assert.deepEqual(parallel.steps[1].dependsOn, []);
  assert.deepEqual(changed.steps[2].dependsOn, ["a", "b"]);
  assert.throws(() => moveToBranch(changed, 0, "b"));
});
test("removing a branch cleans dependencies and the external transfer warning", () => {
  assert.ok(needsExternal(parallel));
  const changed = removeStep(parallel, "b");
  assert.deepEqual(changed.steps[1].dependsOn, ["a"]);
  assert.equal(needsExternal(changed), false);
});

test("У двух параллельных программ общий вход, следующий шаг получает один ответ, объединение — выходы обеих ветвей", () => {
  const s = { ...parallel, steps: parallel.steps.slice(0, 1) };
  const add = (
    x: Scenario,
    i: number,
    action: "parallel" | "next" | "join",
    id: string,
  ) => appendBranch(x, i, action, { ...x.steps[0], id, name: id });
  const two = add(s, 0, "parallel", "b");
  const direct = add(two, 1, "join", "join");
  assert.deepEqual(direct.steps[2].dependsOn, ["a", "b"]);
  assert.deepEqual(pipelineRows(direct), [[0, 1], [2]]);
  const chain = add(two, 1, "next", "c");
  const joined = add(chain, 2, "join", "d");
  assert.equal(s.steps.length, 1);
  assert.deepEqual(
    joined.steps.map((x) => x.dependsOn),
    [[], [], ["b"], ["a", "c"]],
  );
  assert.deepEqual(outputs(joined), ["d"]);
  assert.equal(joined.steps[3].kind, "combine");
  assert.deepEqual(pipelineRows(joined), [[0, 1], [2], [3]]);
  assert.deepEqual(
    pipelineRows({ ...joined, steps: joined.steps.slice().reverse() }),
    [[2, 3], [1], [0]],
  );
  assert.deepEqual(add(chain, 2, "parallel", "e").steps[3].dependsOn, ["b"]);
  assert.throws(() => add(joined, 3, "join", "e"));
});
