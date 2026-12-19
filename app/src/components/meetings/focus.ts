import type { Line, FlowResult } from "../../flows/types.ts";

export const lifetime = 60_000;

export type Cards = {
  pins: FlowResult[];
  hidden: ReadonlySet<string>;
};
export const emptyCards: Cards = { pins: [], hidden: new Set() };

export function updateCards(
  state: Cards,
  action: "pin" | "dismiss",
  row: FlowResult,
): Cards {
  const pins = state.pins.filter((pin) => pin.id !== row.id);
  const hidden = new Set(state.hidden);
  if (action === "dismiss") hidden.add(row.id);
  else {
    hidden.delete(row.id);
    if (pins.length === state.pins.length) pins.unshift(row);
  }
  return { pins, hidden };
}

// The dictionary packs several title/definition pairs into one result.
// Preserve normal paragraphs from model responses.
export function splitHint(row: FlowResult): FlowResult[] {
  if (!row.isHint && row.scenarioId !== "terms") return [row];
  const blocks = row.text.trim().split(/\n\s*\n/);
  if (blocks.length < 2 || !blocks.every((b) => /^[^\n]{1,80}\n\S/u.test(b)))
    return [row];
  return blocks.map((text, i) => ({ ...row, id: row.id + "#" + i, text }));
}

export function selectCards(
  results: readonly FlowResult[],
  meetingId: number,
  state: Cards,
  now: number,
) {
  const pinned = state.pins.filter((pin) => pin.meetingId === meetingId);
  const ids = new Set(pinned.map((p) => p.id));
  const fresh: FlowResult[] = [];
  let next: number | null = null;
  // Results are appended in completion order. Dismissal consumes a slot so
  // a third older hint never reappears when clearing the latest one.
  let slots = 2;
  for (let i = results.length - 1; i >= 0 && slots > 0; i--) {
    const r = results[i];
    if (
      r.meetingId !== meetingId ||
      r.replay ||
      !r.visible ||
      r.status !== "ok" ||
      !r.text.trim()
    )
      continue;
    const expires = r.at + lifetime;
    if (expires <= now) continue;
    for (const card of splitHint(r)) {
      if (ids.has(card.id)) continue;
      slots--;
      if (!state.hidden.has(card.id)) {
        fresh.push(card);
        next = Math.min(next ?? expires, expires);
      }
      if (!slots) break;
    }
  }
  return { pinned, fresh, next };
}

export function lastTurns(lines: readonly Line[]): Line[] {
  let a: Line | undefined, b: Line | undefined;
  const newer = (x: Line, y: Line) =>
    x.start_ms > y.start_ms || (x.start_ms === y.start_ms && x.id > y.id);
  for (const line of lines) {
    if (!line.text.trim()) continue;
    if (!b || newer(line, b)) {
      a = b;
      b = line;
    } else if (!a || newer(line, a)) a = line;
  }
  return a && b ? [a, b] : b ? [b] : [];
}
