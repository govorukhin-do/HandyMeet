// DOM ranges and match.index both count UTF-16 code units. Keep connectors
// within terms (A/B, Node.js), and symbols that are part of .NET, C++ and C#.
const word =
  /(?:\.(?=net\b))?[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[‐‑_./'’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*(?:(?:\+\+|#)\d*)?/giu;

type Slice = { text: string; start: number; end: number };
function expand({ text, start, end }: Slice, keepPunctuation: boolean): string {
  if (start >= end) return "";
  let first: number | undefined;
  let last = 0;
  for (const match of text.matchAll(word)) {
    if (match.index >= end) break;
    const after = match.index + match[0].length;
    if (after <= start) continue;
    first ??= match.index;
    last = after;
  }
  if (first === undefined) return "";
  return keepPunctuation
    ? text.slice(Math.min(start, first), Math.max(end, last)).trim()
    : text.slice(first, last);
}

export function selectedTerm(text: string, start: number, end: number) {
  return expand({ text, start, end }, false);
}

export function selectedPassage(parts: Slice[]) {
  return parts
    .map((part) => expand(part, true))
    .filter(Boolean)
    .join("\n");
}

// Anchor the two actions at the moving end of the selection. Keep Stop
// and Close available even when the first transcript row is selected.
export function selectionPosition(
  row: { left: number; right: number; top: number; bottom: number },
  backwards: boolean,
  viewWidth: number,
  viewHeight: number,
) {
  const above = row.top - 35;
  const below = row.bottom + 5;
  const useAbove = backwards
    ? above >= 2
    : below + 32 > viewHeight && above >= 2;
  const top = useAbove ? above : below;
  const right = viewWidth - (top < 48 ? 112 : 6);
  const width = Math.min(234, right - 6);
  const anchor = backwards ? row.left : row.right;
  return {
    left: Math.max(6, Math.min(right - width, anchor - width / 2)),
    top,
    width,
  };
}
