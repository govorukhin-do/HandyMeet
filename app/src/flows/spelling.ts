import type { Line } from "./types.ts";

// Only whole chunks that sound like spelling qualify. Never mine initials
// from a sentence, a URL or a speaker name.
const sounds = new Map<string, string>();
[
  "эй",
  "би бэ",
  "си цэ",
  "ди дэ",
  "и",
  "эф",
  "джи",
  "эйч эйтч",
  "ай",
  "джей",
  "кей кэй",
  "эл эль",
  "эм",
  "эн",
  "оу",
  "пи пэ",
  "кью",
  "ар эр",
  "эс",
  "ти тэ",
  "ю",
  "ви вэ",
  "даблъю",
  "икс",
  "уай вай",
  "зед зи",
].forEach((forms, i) => {
  for (const s of forms.split(" ")) sounds.set(s, String.fromCharCode(65 + i));
});
function letters(text: string) {
  const words = text
    .trim()
    .replace(
      /^(?:по буквам|букв[аы]|термин|что такое|как расшифровывается)[,:]?\s+/iu,
      "",
    )
    .split(/[\s.,!?…‐‑–—-]+/u)
    .filter(Boolean);
  if (!words.length || words.length > 10) return "";
  let result = "";
  for (const part of words) {
    const value = /^[a-z]$/iu.test(part)
      ? part.toUpperCase()
      : sounds.get(part.toLowerCase());
    if (!value) return "";
    result += value;
  }
  return result;
}

type Run = { value: string; end: number; superseded: boolean };
type Channel = {
  capQuestion?: number;
  run?: Run;
  design?: number;
  planning?: number;
};
export type SpellingState = Map<string, Channel>;
export type SpellingRead = { text: string; run?: Run; possible?: boolean };
const recent = (then: number | undefined, now: number, ms: number) =>
  then !== undefined && now >= then - 250 && now - then <= ms;

// The calling session owns the map and discards it on provider/scenario change.
export function readSpelling(
  state: SpellingState,
  line: Line,
  design: boolean,
): SpellingRead {
  const key = JSON.stringify([
    line.source,
    line.speaker_id || line.speaker_name,
  ]);
  const channel = state.get(key) ?? {};
  state.set(key, channel);
  const previous = channel.run;
  channel.run = undefined;
  const raw = line.text.trim();
  // A repeated suffix across two ASR chunks. Use this only for the
  // immediate answer in this channel, never as lasting domain evidence.
  const asked = channel.capQuestion;
  const target =
    /^(?:что такое|как расшифровывается)\s+([a-z]+)[?!.…]*$/iu.exec(raw)?.[1];
  channel.capQuestion = target === "CAP" ? line.end_ms : undefined;
  if (recent(asked, line.start_ms, 2000) && /^APP[.!…]*$/u.test(raw))
    return { text: "CAPP" };
  if (design) channel.design = line.end_ms;
  const planning =
    /\bcomput(?:er|ed)[ -]+(?:aid(?:ed)?|edit)[ -]+process[ -]+planning\b/iu;
  if (planning.test(raw) || /\bCAPP\b/u.test(raw))
    channel.planning = line.end_ms;
  const confirmed = recent(channel.planning, line.start_ms, 45000);
  // A standalone tail of a just established abbreviation is weak
  // evidence. Leave questions, longer phrases and manual searches alone.
  if (confirmed && /^App[.!?…]*$/u.test(raw)) return { text: "" };
  if (planning.test(raw)) return { text: raw.replace(planning, "CAPP") };
  if (/^CAP[.!?…]*$/u.test(raw)) {
    if (confirmed) return { text: "CAPP" };
    if (recent(channel.design, line.start_ms, 25000))
      return { text: "CAP", possible: true };
  }
  const explicit =
    /^(?:что такое|как расшифровывается|термин|по буквам|букв[аы])\s/iu.test(
      raw,
    );
  const chunk = letters(raw);
  const continuing = previous && recent(previous.end, line.start_ms, 1400);
  if (!chunk || (!continuing && /^(?:и|эм|оу|ю)[.!?…]*$/iu.test(raw)))
    return { text: line.text };
  // A stuttered, hyphenated ending near a design term can be the tail
  // of a longer name. Don't turn that alone into a new model request.
  if (
    !continuing &&
    !explicit &&
    recent(channel.design, line.start_ms, 25000) &&
    /^[A-Z]PP$/u.test(chunk) &&
    /пи[-‑]пи/iu.test(raw)
  )
    return { text: "" };
  if (continuing) previous.superseded = true;
  const value = (continuing ? previous.value : "") + chunk;
  if (value.length > 10) return { text: "" };
  if (
    confirmed &&
    (value === "CAP" || (value === "CAPE" && /^и[.!?…]*$/iu.test(raw)))
  )
    return { text: "CAPP" };
  const run = { value, end: line.end_ms, superseded: false };
  channel.run = run;
  if (value === "CAPP") channel.planning = line.end_ms;
  return {
    text: value.length >= 3 || (explicit && value.length === 2) ? value : "",
    run,
  };
}
