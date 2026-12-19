// DOM ranges and match.index both count UTF-16 code units. Keep connectors
// within terms (A/B, Node.js), and symbols that are part of .NET, C++ and C#.
const word =
  /(?:\.(?=net\b))?[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:[‐‑_./'’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*(?:(?:\+\+|#)\d*)?/giu;

export function selectedTerm(text: string, start: number, end: number): string {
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
  return first === undefined ? "" : text.slice(first, last);
}
