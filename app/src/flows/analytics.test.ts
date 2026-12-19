import test from "node:test";
import assert from "node:assert/strict";
import { defaultDictionary, glossary } from "./glossary.ts";
import { createFlow } from "./engine.ts";

const terms = glossary(defaultDictionary);
function explain(text: string, short = false) {
  const hints = terms.forHint(text);
  return hints.explain(hints.normalize(text), new Set(), short);
}

test("Аналитика и продуктовые термины получают локальные подсказки после нормализации", () => {
  const cases: [string, RegExp][] = [
    [
      "Объясните предметно ориентированность",
      /^Предметная ориентированность\n.*хранилищ/iu,
    ],
    ["В хранилище данных", /^Хранилище данных\n/],
    ["predictive analytics", /^Предиктивная аналитика\n.*прогноз/iu],
    ["Методы предиктивной аналитики", /^Предиктивная аналитика\n/],
    [
      "Применяем описательную аналитику",
      /^Описательная аналитика\n.*произошло/iu,
    ],
    ["О писательную аналитика в отчёте", /^Описательная аналитика\n/],
    ["prescriptive analytics", /^Предписательная аналитика\n/],
    ["Про релиз приложения", /^Релиз\nRelease/],
    ["Эпик", /^Эпик\nEpic/],
    ["A/B testing", /^A\/B-тестирование\n/],
    ["Обсудим а б тестирования", /^A\/B-тестирование\n/],
    ["Нужен эй би тест", /^A\/B-тестирование\n/],
    ["Поговорим о девопс", /^DevOps\nDevelopment.*Operations/s],
  ];
  for (const [text, pattern] of cases) {
    assert.match(explain(text), pattern, text);
    assert.match(explain(text), /Например,/u, text);
    assert.doesNotMatch(explain(text, true), /Например,/u, text);
    assert.equal(terms.normalize(text), text);
  }
});

test("Неясное начало названия аналитики требует различить два смысла, а профессия и обрывки пропускаются", () => {
  assert.match(
    explain("Писательная аналитика?"),
    /описательная.*предписательная/isu,
  );
  for (const text of [
    "Наш аналитик работает из дома",
    "Беседа о писателе",
    "Описательная часть",
    "Хранилище зерна",
    "Релиз альбома",
    "Пресс-релиз",
    "Пресс-релиз приложения",
    "Software press release",
    "Разработка в Epic Games",
    "Epic Games",
    "Go",
    "Простое тестирование",
    "А и Б",
  ])
    assert.equal(explain(text), "", text);
});

test("Собственное определение и повтор сохраняют приоритет над подсказками", () => {
  const term = "девопс";
  const own = glossary("девопс = Команда | Наш отдел");
  const hints = own.forHint(term);
  assert.equal(
    hints.explain(hints.normalize(term), new Set()),
    "Команда\nНаш отдел",
  );
  const seen = new Set<string>();
  assert.match(terms.forHint(term).explain(term, seen), /^DevOps\n/);
  assert.equal(terms.forHint("DevOps").explain("DevOps", seen), "");
});

test("Оба источника получают ответы без запуска модели и очереди", async () => {
  let calls = 0;
  const flow = createFlow({
    load: () => "",
    save: () => {},
    read: async () => "",
    append: async () => {},
    request: async () => {
      calls++;
      return "";
    },
  });
  flow.setActive(["terms"]);
  for (const [id, text] of [
    "Релиз",
    "дев опс",
    "эпик",
    "А/Б-тест",
    "Описательная аналитика",
  ].entries()) {
    await flow.receive({
      id: id + 1,
      meeting_id: 1,
      text,
      speaker_id: "test",
      speaker_name: "Тест",
      source: id % 2 ? "system" : "microphone",
      start_ms: id * 2000,
      end_ms: id * 2000 + 1000,
    });
  }
  assert.equal(calls, 0);
  assert.equal(flow.getSnapshot().results.filter((r) => r.visible).length, 5);
  assert.deepEqual(flow.getSnapshot().pendingHints, []);
});
