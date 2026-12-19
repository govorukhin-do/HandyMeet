import type { Line } from "./types.ts";

// Do not guess from the number of words. A single acronym or name is a
// valid request, as is any explicit entry in the user's own dictionary.
const ack =
  /^(?:ну|вот|да|ага|угу|нет|мгм|угугу|хорошо|отлично|понятно|понял[аи]?|ясно|ладно|правильно|верно|конечно|давай(?:те)?|спасибо|окей|так|значит|э+м*|м+|а+|у+|привет|здравствуйте|пока)$/iu;
const unfinished =
  /^(?:(?:а|ну|и|вот|пожалуйста)\s+)*(?:(?:что\s+(?:такое|за|значит|означает)|как\s+расшифровывается|объясни(?:те)?|расшифруй(?:те)?)(?:\s+пожалуйста)?(?:\s+|$))?(?:(?:этот|эта|это|такой|такая)\s+)?(?:метод(?:ика)?|методологию|методику|методология|подход|аббревиатур[ау]|принцип|термин|модель|фреймворк|концепци[яю]|технологи[яю]|систем[ау]|алгоритм|слов[оа]|сокращение|выражение|понятие|метрик[ау]|инструмент|стратеги[яю]|практик[ау]|теори[яю]|процесс|название|паттерн)?$/iu;

export function classifyFragment(text: string, recent?: Line[], startMs = 0) {
  const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length || words.every((word) => ack.test(word))) return "ignore";
  const phrase = words.join(" ");
  if (
    /^(?:до свидания|добрый (?:день|вечер)|доброе утро|большое спасибо)$/iu.test(
      phrase,
    )
  )
    return "ignore";
  if (!unfinished.test(phrase)) return "term";
  // A request to expand an acronym can refer to a previous assistant turn.
  // Use only the terms branch's shareable context, never the full transcript.
  const previous = recent?.[recent.length - 1];
  if (
    previous &&
    startMs >= previous.start_ms &&
    startMs - previous.end_ms <= 15_000 &&
    /^(?:а )?(?:как расшифровывается|расшифруй(?:те)?)$/iu.test(phrase)
  )
    return "term";
  return "prefix";
}

// Consume at most one adjacent ASR fragment. Audio time works equally for
// live input and replays. No delayed job remains when the user stops talking.
export function joinQuestion(prefix: Line | undefined, line: Line) {
  if (
    !prefix ||
    prefix.meeting_id !== line.meeting_id ||
    prefix.source !== line.source ||
    prefix.speaker_id !== line.speaker_id ||
    (!line.speaker_id && prefix.speaker_name !== line.speaker_name) ||
    line.start_ms < prefix.end_ms - 250 ||
    line.start_ms > prefix.end_ms + 2000 ||
    /^(?:а\s+)?(?:что|почему|когда|где|зачем|как|кто|объясни(?:те)?|расшифруй(?:те)?)(?:\s|[?!])/iu.test(
      line.text.trim(),
    )
  )
    return line.text;
  return prefix.text.replace(/[\s?!.…,:-]+$/u, "") + " " + line.text.trim();
}

// Only the default live assistant uses this filter. An explicit question,
// selected text and dictionary matches take precedence.
export function conversationalFragment(text: string) {
  const words = (text.match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
  if (
    /^(?:что|как|расшифруй(?:те)?|объясни(?:те)?|what|explain|define)\s/iu.test(
      words,
    )
  )
    return false;
  if (
    /^(?:м+г+м*|м+(?: м+)*|mm+|okay|ok|ну|короче|ладно|наверное|например|пример|дальше|так вот|не знаю|подумаю|завершаю|заканчиваю|продолжаем|слушаю|аналитик|менеджер|разработчик|открытая|закрытая|хранилище|спрашивай(?:те)?(?: ч[её] нибудь)?|короче ладно)$/iu.test(
      words,
    )
  )
    return true;
  // Keep mixed-language expressions and acronyms even in incomplete sentences.
  if (/[a-z]|[А-ЯЁ]{2}/u.test(words)) return false;
  return (
    /^(?:о|об) \p{L}+ или (?:(?:о|об) )?\p{L}+$/iu.test(words) ||
    /^(?:[а-яё]+(?:аешь|яешь)|(?:более|менее) [а-яё]+(?:ые|ие))$/iu.test(
      words,
    ) ||
    / (?:про|на|или|и|но|в|с|из|по|для|к|без|например|несколько)$/iu.test(words)
  );
}
