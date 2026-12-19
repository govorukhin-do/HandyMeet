import test from "node:test";
import assert from "node:assert/strict";
import { glossary, defaultDictionary } from "./glossary.ts";

const words = glossary(defaultDictionary);
function hint(text: string, short = false) {
  return words.forHint(text).explain(text, new Set(), short);
}

test("Примеры инженерных терминов получают местные подсказки без ожидания помощника", () => {
  const cases: [string, RegExp][] = [
    [
      "Попробуйте кад компьютер дизайн.",
      /^CAD\nComputer-Aided Design/,
    ],
    ["Что означает РПА?", /^RPA\nRobotic Process Automation/],
    ["Coach day.", /^Coach Day\nВ работе над проектом/],
    ["На ПИЧ стартапу дали две минуты.", /^Питч\n/],
    ["Бизнес-трансформация.", /^Бизнес-трансформация\n/],
    [
      "Курс машинного обучения доступен онлайн.",
      /^Машинное обучение\n/,
    ],
    ["Каталог технологической оснастки.", /^Технологическая оснастка\n/],
    [
      "При сверлении деталей кондуктор фиксирует заготовку.",
      /^Сверлильный кондуктор\n/,
    ],
    ["Проверка чат-бота.", /^Чат-бот\n/],
    ["Пример программных роботов", /^Программный робот\n/],
    [
      "Инженер для симуляции применяет методы искусственного интеллекта.",
      /^Симуляция\n.*\n\nИскусственный интеллект\n/s,
    ],
  ];
  for (const [text, expected] of cases) {
    assert.match(hint(text), expected, text);
    assert.match(hint(text), /Например,/u, text);
    assert.doesNotMatch(hint(text, true), /Например,/u, text);
    assert.equal(words.normalize(text), text);
  }
});

test("Общеупотребительные слова, обрывки и спорные созвучия не получают техническое объяснение", () => {
  for (const text of [
    "Проехал по КАД.",
    "Инженер едет по КАД.",
    "Система оплаты проезда по КАД.",
    "Три кадра.",
    "200 CAD",
    "Что такое КАД у города?",
    "Стоим на КАД.",
    "Мой кат.",
    "Кад.",
    "Какой курс CAD?",
    "В автобус зашёл кондуктор.",
    "Пич",
    "ПИЧ на карте.",
    "Технологическая операция.",
    "C O A.",
    "TH.",
    "симуляция болезни",
    "Систем установка.",
    "Для команды нужен коуч.",
  ]) {
    assert.equal(hint(text), "", text);
  }
});

test("Личные значения имеют приоритет, разные формы одного термина не создают повторы", () => {
  const own = glossary("РПА = Моя система | Внутренний термин.");
  assert.match(
    own.forHint("Что означает РПА?").explain("Что означает РПА?", new Set()),
    /^Моя система\n/,
  );
  const custom = glossary("RPA = RPA | Свой вариант.");
  assert.doesNotMatch(
    custom.forHint("РПА").explain("РПА", new Set()),
    /Robotic/,
  );
  assert.equal(custom.forHint("RPA").lookup("RPA").expandsAcronym, false);
  const known = new Set<string>();
  assert.match(
    words.forHint("Чат-бот").explain("Чат-бот", known),
    /^Чат-бот\n/,
  );
  assert.equal(words.forHint("чат-бота").explain("чат-бота", known), "");
  assert.equal(
    words.forHint("Что означает РПА?").normalize("Что означает РПА?"),
    "Что означает RPA?",
  );
});
