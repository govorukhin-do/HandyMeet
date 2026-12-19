import { hints, type Config, type Scenario } from "./types.ts";
import { interview } from "./interview.ts";
import { dictionaryVersion, upgradeDictionary } from "./glossary.ts";

// Recognize only the unmodified legacy defaults. A changed prompt, endpoint,
// source or even a renamed step belongs to the user and must be preserved.
const chat = {
  kind: "llm",
  dependsOn: [],
  url: "http://127.0.0.1:12468/v1/chat/completions",
  model: "gemma3:4b",
  timeoutMs: 90000,
} as const;
const originals: Scenario[] = [
  {
    ...interview,
    name: "AJTBD · следующий вопрос · Ollama",
    steps: interview.steps.map((s) => ({ ...s, url: chat.url })),
  },
  {
    id: "terms",
    name: "Подсказки по терминам",
    source: "system",
    steps: [{ id: "terms", name: "Словарь", kind: "glossary", dependsOn: [] }],
  },
  {
    id: "coach",
    name: "Объяснения с примером · Ollama",
    source: "system",
    contextSeconds: 45,
    steps: [
      {
        ...chat,
        dependsOn: [],
        id: "explain",
        name: "Объяснение",
        prompt:
          "Выдели новый специальный термин из последней реплики. Если в ней нет нового термина, ответь только [SKIP]. Иначе объясни его по-русски в одном-двух коротких абзацах с простым практическим примером. Не повторяй термины из контекста.",
      },
    ],
  },
  {
    id: "actions",
    name: "Договорённости · Ollama",
    source: "both",
    contextSeconds: 90,
    steps: [
      {
        ...chat,
        dependsOn: [],
        id: "actions",
        name: "Следующий шаг",
        prompt:
          "Выдели из последней реплики только явно сформулированные договорённости. Кто, что сделает и к какому сроку, если это названо? Для остальных реплик ответь только [SKIP].",
      },
    ],
  },
];

function shape(value: Scenario) {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => a.localeCompare(b)),
        )
      : item,
  );
}

export function upgradePresets(config: Config): Config {
  const scenarios: Scenario[] = [hints, interview];
  const ids = new Set(config.scenarios.map((s) => s.id));
  const replacements = new Map<string, string>();
  // An orphaned active id is not consent to send lines to a restored assistant.
  if (!ids.has(interview.id)) replacements.set(interview.id, "");
  for (const item of config.scenarios) {
    // Prior builds hard-coded system input. Only migrate the exact factory
    // definition, leaving custom versions and other speakers' filters alone.
    if (
      item.id === hints.id &&
      (shape(item) === shape(hints) ||
        shape(item) === shape({ ...hints, source: "system" }))
    )
      continue;
    if (item.id === interview.id && shape(item) === shape(interview)) continue;
    const original = originals.find((s) => item.id === s.id);
    if (!original) {
      scenarios.push(item);
      continue;
    }
    if (shape(item) === shape(original)) {
      if (item.id === "coach") replacements.set("coach", hints.id);
      if (item.id === "actions") replacements.set("actions", "");
      continue;
    }
    let id = "custom-" + item.id;
    for (let n = 2; ids.has(id); n++) id = "custom-" + item.id + "-" + n;
    ids.add(id);
    const name =
      (item.id === interview.id && item.name === interview.name) ||
      (item.id === hints.id && item.name === hints.name)
        ? item.name + " · копия"
        : item.name;
    scenarios.push({ ...item, name, id });
    replacements.set(item.id, id);
  }
  const valid = new Set(scenarios.map((s) => s.id));
  const activeIds = Array.from(
    new Set(
      config.activeIds
        .map((id) => replacements.get(id) ?? id)
        .filter((id) => valid.has(id)),
    ),
  );
  return {
    scenarios,
    activeIds,
    dictionary: upgradeDictionary(config.dictionary, config.dictionaryVersion),
    dictionaryVersion,
    familiar: config.familiar,
    hintStyle: "short",
    exampleContext:
      typeof config.exampleContext === "string"
        ? config.exampleContext.slice(0, 1500)
        : "",
    exampleScenarioId:
      typeof config.exampleScenarioId === "string"
        ? config.exampleScenarioId
        : "",
  };
}
