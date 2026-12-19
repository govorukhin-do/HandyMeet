import { test } from "node:test";
import assert from "node:assert/strict";
import type { FlowResult, Line } from "../../flows/types.ts";
import {
  selectCards,
  lastTurns,
  splitHint,
  updateCards,
  emptyCards,
} from "./focus.ts";

function hint(n: number): FlowResult {
  return {
    id: "h" + n,
    at: n * 1000,
    meetingId: 3,
    utteranceId: n,
    scenarioId: "terms",
    scenarioName: "Подсказки",
    stepId: "terms",
    stepName: "Подсказка",
    kind: "result",
    status: "ok",
    text: "Термин " + n,
    original: "",
    normalized: "",
    startMs: 0,
    speaker: "Я",
    visible: true,
    replay: false,
  };
}
test("ten terms remain live for a full minute with independent pins, dismissal and expiry", () => {
  const rows = Array.from({ length: 10 }, (_, i) => hint(i + 1));
  let state = updateCards(emptyCards, "pin", rows[0]);
  state = updateCards(state, "pin", rows[1]);
  const view = (now: number) => selectCards(rows, 3, state, now);
  assert.deepEqual(
    view(11800).pinned.map((x) => x.id),
    ["h2", "h1"],
  );
  assert.deepEqual(
    view(11800).fresh.map((x) => x.id),
    ["h10", "h9", "h8", "h7", "h6", "h5", "h4", "h3"],
  );
  assert.equal(view(11800).next, 63000);
  assert.equal(view(62999).fresh.length, 8);
  assert.equal(view(63000).fresh.length, 7);
  assert.equal(view(63000).next, 64000);
  assert.deepEqual(
    view(69000).fresh.map((x) => x.id),
    ["h10"],
  );
  assert.equal(view(70000).fresh.length, 0);
  assert.equal(view(90000).pinned.length, 2);
  assert.equal(view(90000).next, null);
  state = updateCards(state, "dismiss", rows[9]);
  assert.deepEqual(
    view(11800).fresh.map((x) => x.id),
    ["h9", "h8", "h7", "h6", "h5", "h4", "h3"],
  );
  state = updateCards(state, "pin", rows[0]);
  assert.equal(view(90000).pinned.length, 1);
  assert.equal(selectCards(rows, 9, state, 12000).pinned.length, 0);
});
test("out-of-order arrivals sort by completion and do not duplicate an id or schedule hidden cards", () => {
  const rows = [hint(5), hint(1), hint(2), hint(3), hint(4), hint(4)];
  const state = updateCards(
    updateCards(emptyCards, "dismiss", hint(1)),
    "pin",
    hint(2),
  );
  const { fresh, next } = selectCards(rows, 3, state, 32000);
  assert.deepEqual(
    fresh.map((x) => x.id),
    ["h5", "h4", "h3"],
  );
  assert.equal(next, 63000);
  assert.equal(selectCards(rows, 3, state, 65000).next, null);
});

test("all terms in one result keep source order and share an expiry", () => {
  const row = { ...hint(1), text: "A\nOne\n\nB\nTwo\n\nC\nThree" };
  const { fresh, next } = selectCards([row, row], 3, emptyCards, 31999);
  assert.deepEqual(
    fresh.map((x) => x.id),
    ["h1#0", "h1#1", "h1#2"],
  );
  assert.equal(next, 61000);
});

test("replay, errors, hidden results and other meetings cannot displace live hints", () => {
  const data = [
    hint(1),
    hint(2),
    { ...hint(3), meetingId: 7 },
    { ...hint(4), replay: true },
    { ...hint(5), visible: false },
    { ...hint(6), status: "error" as const },
  ];
  assert.deepEqual(
    selectCards(data, 3, emptyCards, 10000).fresh.map((x) => x.id),
    ["h2", "h1"],
  );
});
test("two dictionary terms from one utterance can be pinned independently", () => {
  const row = {
    ...hint(1),
    text: "Webhook\nУведомление.\n\nMVP\nВерсия продукта.",
  };
  const cards = splitHint(row);
  assert.equal(cards.length, 2);
  assert.equal(
    splitHint({ ...row, scenarioId: "copy", isHint: true }).length,
    2,
  );
  const v = selectCards(
    [row],
    3,
    updateCards(emptyCards, "pin", cards[0]),
    2000,
  );
  assert.match(v.pinned[0].text, /Webhook/);
  assert.match(v.fresh[0].text, /MVP/);
  assert.equal(
    splitHint({ ...row, text: "Абзац о термине.\n\nНапример, доставка." })
      .length,
    1,
  );
});
test("use audio time even when channels finish in different order", () => {
  const lines = [3, 1, 5, 4].map(
    (n) => ({ id: n, start_ms: n * 1000, text: "реплика " + n }) as Line,
  );
  assert.deepEqual(
    lastTurns(lines).map((x) => x.id),
    [4, 5],
  );
  assert.deepEqual(
    lines.map((x) => x.id),
    [3, 1, 5, 4],
  );
});

test("an open example keeps just its parent after expiry without duplicating pinned or hidden cards", () => {
  const row = hint(2);
  const view = (state: typeof emptyCards, now = 90000) =>
    selectCards([row], 3, state, now, [row]);
  assert.deepEqual(view(emptyCards, 3000).fresh, [row]);
  assert.deepEqual(view(emptyCards).fresh, [row]);
  assert.equal(view(emptyCards).next, null);
  assert.equal(view(updateCards(emptyCards, "pin", row)).fresh.length, 0);
  assert.equal(view(updateCards(emptyCards, "dismiss", row)).fresh.length, 0);
  assert.equal(selectCards([], 4, emptyCards, 90000, [row]).fresh.length, 0);
});
