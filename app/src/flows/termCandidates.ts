import type { Line } from "./types.ts";
import { lookupTerm } from "./lookupTerms.ts";
import { termKey } from "./recognition.ts";

export const isExplicit = (s: string) =>
  /(?:что (?:такое|означает|значит)|как расшифр|объясни|расшифруй|what is|define|explain)/iu.test(
    s,
  );

// Only continue a phrase within the same source and speaker. Offsets here
// are UTF-16 offsets, shared by RegExp, DOM selections and slice().
export function detectionWindow(line: Line, previous?: Line) {
  const join =
    previous &&
    previous.source === line.source &&
    previous.meeting_id === line.meeting_id &&
    (previous.speaker_id || previous.speaker_name) ===
      (line.speaker_id || line.speaker_name) &&
    line.start_ms >= previous.end_ms - 250 &&
    line.start_ms <= previous.end_ms + 1700 &&
    !/[.!?…]$/u.test(previous.text.trim()) &&
    !isExplicit(line.text);
  const prefix = join
    ? previous.text.trim().split(/\s+/u).slice(-4).join(" ") + " "
    : "";
  return { text: prefix + line.text, offset: prefix.length };
}
const word = /[\p{L}\p{N}_]/u;
const safe = /^[\p{L}\p{N}.][\p{L}\p{M}\p{N}#.'’+/‐‑_ -]{0,76}$/u;
// Suppress generic standalone suggestions, not technical phrases such as
// "computer vision", glossary entries, or words the user selected.
const ordinary =
  /^(?:computers?|settings?|rules?|tools?|engineering|компьютер(?:а|у|ом|е|ы|ов|ам|ами|ах)?|настрой(?:к[аиуе]|кой|кам|ками|ках|ку|ке|ок)|правил(?:о|а|у|ом|е|ам|ами|ах)?|инструмент(?:а|у|ом|е|ы|ов|ам|ами|ах)?|систем(?:а|ы|е|у|ой|ам|ами|ах)?|инженерн(?:ые|ых|ым|ыми) расч[её]т(?:ы|ов|ам|ами|ах)?|secondReading)$/iu;
export const commonWordOnly = (text: string) =>
  ordinary.test(text.trim().replace(/[.!?…]+$/u, ""));
const ignore =
  /^(?:метод|термин|технология|паттерн|подход|слово|модель|алгоритм|система|объясни|это|да|ну|нет|вот|сегодня|вчера|завтра|спасибо|пример|например|так|всё|здесь|потом|подожди|конечно|понятно|готово|привет)$/iu;
// Plain conversation, especially one-word replies, needs a detector verdict.
export const directQuestion = (text: string) =>
  isExplicit(text) && !/(?:\s(?:и|или|либо|and|or)\s|[,;])/iu.test(text);
export function findCandidates(
  text: string,
  offset: number,
  masked: string,
  found: string[],
  fallbackText: string,
) {
  const matches: { start: number; end: number; name: string }[] = [];
  const fallback = lookupTerm(fallbackText);
  // A whole sentence containing Latin words must never become a hybrid query.
  const protectedParts = [
    ...text.matchAll(
      /(?:https?:\/\/|www\.)\S+|[^\s<>@]+@[^\s<>@]+|(?:[\p{L}\d_-]+\.)+(?:com|net|org|ru|io|ai|dev|app|рф|edu|gov|test)(?:\/\S*)?(?![\p{L}\d])/giu,
    ),
  ];
  if (
    fallback &&
    (directQuestion(fallbackText) ||
      (!found.length &&
        /^(?:[A-ZА-ЯЁ0-9]{2,}|[A-Z][a-z]+[A-Z][a-zA-Z]+)$/u.test(fallback)))
  )
    found = [...found, fallback];
  for (const raw of found) {
    if (typeof raw !== "string") continue;
    const name = raw.trim();
    if (
      name.length < 2 ||
      !safe.test(name) ||
      ignore.test(name) ||
      (ordinary.test(name) &&
        !(directQuestion(fallbackText) && name === fallback)) ||
      name.split(/\s+/u).length > 6 ||
      !/\p{L}/u.test(name)
    )
      continue;
    let start = masked.indexOf(name);
    while (start !== -1) {
      const end = start + name.length;
      if (
        end > offset &&
        !protectedParts.some(
          (m) => start < (m.index ?? 0) + m[0].length && end > (m.index ?? 0),
        ) &&
        !word.test(text[start - 1] ?? "") &&
        !word.test(text[end] ?? "") &&
        !/[\\/@:=]/.test(text[start - 1] ?? "") &&
        !/[@:=]/.test(text[end] ?? "")
      ) {
        matches.push({ name, start, end });
        break;
      }
      start = masked.indexOf(name, start + 1);
    }
  }
  const accepted: string[] = [];
  const seen = new Set<string>();
  let through = -1;
  for (const { name, start, end } of matches.sort(
    (a, b) => a.start - b.start || b.end - a.end,
  )) {
    const k = termKey(name);
    if (start < through || seen.has(k)) continue;
    accepted.push(name);
    through = end;
    seen.add(k);
  }
  return accepted;
}
