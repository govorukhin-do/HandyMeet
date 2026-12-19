import { interview, assistantUrl } from "./interview.ts";
export type Line = {
  id: number;
  meeting_id: number;
  speaker_id: string;
  speaker_name: string;
  source: "system" | "microphone";
  start_ms: number;
  end_ms: number;
  text: string;
  label?: string;
};
export type Step = {
  id: string;
  name: string;
  kind: "glossary" | "llm" | "webhook" | "combine";
  dependsOn: string[];
  url?: string;
  model?: string;
  prompt?: string;
  allowExternal?: boolean;
  timeoutMs?: number;
  show?: boolean;
  hintStyle?: HintStyle;
};
export type Scenario = {
  summaryFocus?: string;
  id: string;
  name: string;
  source: Line["source"] | "both";
  steps: Step[];
  contextSeconds?: number;
};
export type FlowResult = {
  id: string;
  kind: "result";
  status: "ok" | "error" | "skipped";
  meetingId: number;
  utteranceId: number;
  scenarioId: string;
  scenarioName: string;
  stepId: string;
  stepName: string;
  text: string;
  original: string;
  normalized: string;
  startMs: number;
  speaker: string;
  replay: boolean;
  at: number;
  visible: boolean;
  isHint?: boolean;
  term?: string;
  runId?: string;
};
export type HintStyle = "short" | "example";
export type Config = {
  familiar?: string[];
  hintStyle: HintStyle;
  scenarios: Scenario[];
  activeIds: string[];
  dictionary: string;
  dictionaryVersion?: number;
  modeSelectionVersion?: number;
};
export type State = Config & {
  // Optional integration overrides are scoped to this running flow.
  exampleContext?: string;
  exampleScenarioId?: string;
  results: FlowResult[];
  pendingHints: Line[];
  preview?: { line: Line; text: string };
  busy: number;
  error: string | null;
};

const validId = (s: unknown) =>
  typeof s === "string" && !!s.trim() && s.length <= 128;
export function endpoint(step: Step) {
  const raw = step.url?.trim();
  if (!raw) throw Error("Укажите адрес обработчика");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw Error("Некорректный адрес обработчика");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    !(url.protocol === "https:" || (local && url.protocol === "http:"))
  )
    throw Error(
      "Используйте HTTPS или HTTP на этом компьютере, без пароля в адресе",
    );
  if (!local && step.allowExternal !== true)
    throw Error("Для отправки текста на внешний сервер нужно явное разрешение");
  if (step.kind === "llm" && url.pathname.replace(/\/$/, "") === "/v1")
    url.pathname = "/v1/chat/completions";
  return url.href;
}
export function validateScenario(s: Scenario) {
  if (s.summaryFocus !== undefined &&
      (typeof s.summaryFocus !== "string" || s.summaryFocus.length > 400))
    throw Error("До 400 символов в пожелании к итогам сценария");
  if (!validId(s.id) || !s.name?.trim())
    throw Error("Укажите название сценария");
  if (!["system", "microphone", "both"].includes(s.source))
    throw Error("Укажите источник");
  if (
    s.contextSeconds !== undefined &&
    (!Number.isFinite(s.contextSeconds) ||
      s.contextSeconds < 0 ||
      s.contextSeconds > 3600)
  )
    throw Error("Длина контекста от 0 до 3600 секунд");
  if (!Array.isArray(s.steps) || s.steps.length < 1 || s.steps.length > 32)
    throw Error("В сценарии нужно от 1 до 32 шагов");
  const byId = new Map(s.steps.map((step) => [step.id, step]));
  if (byId.size !== s.steps.length)
    throw Error("Идентификаторы шагов должны различаться");
  const visited = new Set<string>(),
    stack = new Set<string>();
  const visit = (id: string) => {
    if (stack.has(id)) throw Error("В сценарии есть цикл");
    if (visited.has(id)) return;
    const step = byId.get(id);
    if (!step) throw Error("Шаг зависит от отсутствующего шага");
    if (!validId(step.id) || !step.name?.trim())
      throw Error("Укажите название шага");
    if (!["glossary", "llm", "webhook", "combine"].includes(step.kind))
      throw Error("Неизвестный обработчик");
    if (step.kind === "webhook" || step.kind === "llm") endpoint(step);
    if (step.kind === "llm" && !step.model?.trim())
      throw Error("Укажите название модели");
    if (
      step.timeoutMs !== undefined &&
      (!Number.isFinite(step.timeoutMs) ||
        step.timeoutMs < 1000 ||
        step.timeoutMs > 120000)
    )
      throw Error("Таймаут от 1 до 120 секунд");
    if (
      !Array.isArray(step.dependsOn) ||
      new Set(step.dependsOn).size !== step.dependsOn.length
    )
      throw Error("Проверьте зависимости шагов");
    stack.add(id);
    step.dependsOn.forEach(visit);
    stack.delete(id);
    visited.add(id);
  };
  s.steps.forEach((step) => visit(step.id));
}

export const hints: Scenario = {
  id: "terms",
  name: "Подсказки",
  source: "both",
  contextSeconds: 45,
  steps: [{ id: "terms", name: "Подсказка", kind: "glossary", dependsOn: [] }],
};
export const defaultScenarios: Scenario[] = [hints, interview];

export function isBuiltIn(id: string) {
  return id === hints.id || id === interview.id;
}

// Snapshot once at start. Later scenario switches must not overwrite live edits.
export function meetingSummaryFocus(selected: Scenario[]) {
  const wishes = selected.flatMap((s) =>
    !isBuiltIn(s.id) && typeof s.summaryFocus === "string"
      ? [s.summaryFocus.trim()]
      : [],
  );
  return Array.from(new Set(wishes.filter(Boolean))).join("\n");
}

// A copied hint is an editable assistant step. Changing the processor or
// connecting a different input makes it an ordinary step of that type.
export function hintStep(scenario: Scenario) {
  if (scenario.id === hints.id) return hints.steps[0];
  return scenario.steps.find(
    (step) =>
      step.hintStyle &&
      step.kind === "llm" &&
      step.url === assistantUrl &&
      step.dependsOn.length === 0,
  );
}

export function isHintScenario(scenario: Scenario) {
  return !!hintStep(scenario);
}

export function cloneScenario(
  source: Scenario,
  name: string,
  hintStyle: HintStyle,
): Scenario {
  const copy = structuredClone(source);
  if (source.id === hints.id)
    copy.steps = [{ ...assistantStep(hintStyle), hintStyle }];
  copy.id = crypto.randomUUID();
  copy.name = name;
  return copy;
}

export function assistantStep(style: HintStyle): Step {
  return {
    id: "terms",
    name: "Подсказка",
    kind: "llm",
    dependsOn: [],
    url: assistantUrl,
    model: "gemma3:4b",
    timeoutMs: 90000,
    prompt: [
      "Выдели один новый специальный термин из последней реплики. Термин может быть произнесён отдельно, без вопроса или предложения.",
      "Если вопрос разбит, в поле text находится полная фраза. Объясни конкретное название, а не общее слово «метод», «подход» или «термин». На поддакивания, фамилии без специального значения и обрывки без названия ответь [SKIP].",
      "Не объясняй бытовые слова, профессии и детали уже приведённого примера без прямого вопроса. Не придумывай название по обрывку фразы.",
      "Для аббревиатуры сразу раскрой каждую букву на языке оригинала и поясни смысл по-русски.",
      "Если просят уточнить расшифровку без названия, найди ближайший подходящий термин в контексте и ответь на вопрос. Если термин неоднозначен, не угадывай.",
      "В остальных случаях не повторяй термины из контекста. Если нет нового термина или понятного уточнения, ответь только [SKIP].",
      style === "short"
        ? "Дай название термина и определение на русском языке одним коротким предложением без примеров."
        : "Объясни термин по-русски в одном-двух коротких абзацах с простым практическим примером.",
    ].join(" "),
  };
}
