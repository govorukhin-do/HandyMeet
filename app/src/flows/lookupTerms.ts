import { classifyFragment } from "./hintQuestions.ts";

// Identify a compact label, not an explanation. Uncertain full sentences
// still go to the assistant through the ordinary speech queue.
const prefix =
  /^(?:(?:ну|а|и|вот|пожалуйста)[,\s]+)*(?:что\s+(?:это\s+)?(?:за|такое|значит|означает)|как\s+расшифровыва(?:ется|ются)|объясни(?:те)?|расшифруй(?:те)?|what\s+(?:is|are)|explain|define)[,\s]+(?:пожалуйста[,\s]+)?(.+)$/iu;
const suffix =
  /^(.+?)[\s,–—-]+(?:это\s+)?(?:что\s+(?:это\s+)?(?:такое|значит|означает)|как\s+расшифровыва(?:ется|ются))$/iu;
const category =
  /^(?:метод(?:ика)?|методику|методологию|подход|принцип(?:ы)?|термин|аббревиатур[ау]|концепци[яю]|технологи[яю]|понятие|сокращение|слово|алгоритм|модель|паттерн|the\s+term)\s+/iu;
const filler =
  /^(?:это|эту|его|их|кто|как|зачем|почему|когда|что|давайте|сейчас|подождите|замечательно|слышно|секунду|продолжай(?:те)?|представляешь|okay|hello|thanks|yes|no|ok|thank you|а|я|мы|ты|он|она|всё|ничего|хорошо|каждый|каждое|каждая|каждые|они)(?:\s|$)/iu;
export function lookupTerm(text: string): string | undefined {
  const phrase = text
    .trim()
    .replace(/[?.!…,:;]+$/u, "")
    .trim();
  const question = prefix.exec(phrase)?.[1] ?? suffix.exec(phrase)?.[1];
  const label = (question ?? phrase)
    .replace(category, "")
    .replace(/^[«"“]|[»"”]$/gu, "")
    .trim();
  if (
    label.length < 2 ||
    label.length > 64 ||
    filler.test(label) ||
    classifyFragment(label) !== "term"
  )
    return;
  if (!/^[\p{L}\p{N}][\p{L}\p{N}+#./\s-]*$/u.test(label)) return;
  const words = label.split(/\s+/u);
  if (question) return words.length <= 6 ? label : undefined;
  if (
    words.length === 1 ||
    (words.length <= 4 && /[a-z]/iu.test(label)) ||
    (words.length <= 3 &&
      (label !== phrase ||
        /^(?:[А-ЯЁ0-9-]{2,}\s*)+$/u.test(label) ||
        /^[а-яё-]+(?:ая|ое|ые|ый|ий|ой)\s+[а-яё-]+(?:ция|ние|ость|изм|ика|инг|ка|тка|ки)$/iu.test(
          label,
        )))
  )
    return label;
}
