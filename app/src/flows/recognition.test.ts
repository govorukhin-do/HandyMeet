import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlow, type Adapters } from "./engine.ts";
import {
  modeFromStorage,
  pickerTransition,
  lookupTransition,
  type RecognitionMode,
} from "./recognition.ts";
import type { Line } from "./types.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const row = (id: number, text: string): Line => ({
  id,
  meeting_id: 88,
  source: "system",
  speaker_name: "Тестовый участник",
  speaker_id: "a",
  start_ms: id * 2000,
  end_ms: id * 2000 + 1500,
  text,
});
function fixture(
  mode: RecognitionMode,
  detect: Adapters["detect"],
  hold = false,
  recheck?: Adapters["recheck"],
) {
  const requests: Record<string, unknown>[] = [];
  const answers: ((content: string) => void)[] = [];
  const calls: { timeout: number; signal?: AbortSignal }[] = [];
  const saved: Record<string, unknown>[] = [];
  const flow = createFlow({
    mode: () => mode,
    detect,
    recheck,
    load: () => "",
    save: () => {},
    read: async () => "",
    append: async (_, entry) => {
      saved.push(entry);
    },
    request: async (_, body, _allowed, timeout, signal) => {
      requests.push(body);
      calls.push({ timeout, signal });
      const text = hold
        ? await new Promise<string>((ok) => answers.push(ok))
        : "Ответ";
      return JSON.stringify({ choices: [{ message: { content: text } }] });
    },
  });
  return { flow, requests, answers, saved, calls };
}
test("старые настройки и недоступный провайдер не включают облако помимо выбора", () => {
  assert.equal(modeFromStorage(null), "hybrid");
  assert.equal(modeFromStorage("subscription"), "hybrid");
  assert.equal(modeFromStorage("local"), "local");
  assert.equal(modeFromStorage("broken"), "local");
  const chosen = pickerTransition(
    { tag: "open", mode: "local" },
    { type: "choose", mode: "cloud" },
  );
  assert.deepEqual(chosen, { tag: "confirm", mode: "local", next: "cloud" });
  assert.deepEqual(pickerTransition(chosen, { type: "cancel" }), {
    tag: "open",
    mode: "local",
  });
  assert.deepEqual(
    pickerTransition(
      { tag: "saving", mode: "local", next: "hybrid" },
      { type: "failure", message: "нет связи" },
    ),
    { tag: "error", mode: "local", message: "нет связи" },
  );
});
test("автомат не принимает ответ после отмены или повторный запуск после ответа", () => {
  assert.equal(lookupTransition("queued", "start"), "running");
  assert.equal(lookupTransition("running", "cancel"), "cancelled");
  assert.equal(lookupTransition("cancelled", "success"), "cancelled");
  assert.equal(lookupTransition("answered", "start"), "answered");
  assert.equal(lookupTransition("running", "failure"), "failed");
});
test("DevOps в словаре не мешает искать Kafka и Saga. Каждую можно отменить отдельно", async (t) => {
  const { flow, requests, answers, saved } = fixture(
    "hybrid",
    async () => ["DevOps", "Kafka", "Saga", "Kafka", "Выдумка"],
    true,
  );
  t.after(() => flow.cancel(88));
  const r = flow.receive(
    row(1, "Закрытая информация. Нам нужны DevOps, Kafka и паттерн Saga."),
  );
  await tick();
  const pending = flow.getSnapshot().pendingHints;
  assert.deepEqual(
    pending.map((l) => l.label),
    ["Kafka", "Saga"],
  );
  assert.equal(requests.length, 2);
  assert.match(flow.getSnapshot().results[0].text, /DevOps/);
  assert.doesNotMatch(
    JSON.stringify(requests),
    /Закрытая информация|Тестовый участник/,
  );
  assert.equal(requests[0].handyHint, true);
  assert.ok(requests.every((r) => !("handyExample" in r)));
  flow.cancelLookup(pending[0]);
  answers[0]("Лишнее");
  answers[1]("Saga — пример");
  await r;
  assert.equal(saved.filter((s) => s.kind === "transcript").length, 1);
  assert.equal(flow.getSnapshot().results.length, 2);
  assert.match(flow.getSnapshot().results[1].text, /Saga/);
});
test("локальная ошибка не пересылает всю реплику в облако, обычная речь не расходует подписку", async () => {
  const { flow, requests } = fixture("hybrid", async () => {
    throw Error("детектор недоступен");
  });
  await flow.receive(row(1, "Обсудили это с коллегами в соседнем кабинете."));
  assert.equal(requests.length, 0);
  await flow.receive(row(2, "Что такое токенизация?"));
  assert.equal(requests.length, 1);
});
test("смена режима и остановка не пропускают запоздавший результат детектора", async () => {
  let ready!: (terms: string[]) => void;
  const { flow, requests } = fixture(
    "hybrid",
    () =>
      new Promise((done) => {
        ready = done;
      }),
  );
  const task = flow.receive(row(1, "Выбрали Kafka для очереди"));
  await tick();
  await flow.switchAssistant(88, async () => false, "local");
  ready(["Kafka"]);
  await task;
  assert.equal(requests.length, 0);
});
test("облачный режим разбирает реплику в облаке без вызова локальной модели", async () => {
  const { flow, requests } = fixture("cloud", async () => {
    throw Error("не вызывать");
  });
  await flow.receive(row(1, "Нам нужны DevOps, Kafka и паттерн Saga."));
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests), /Kafka/);
  assert.match(JSON.stringify(requests), /Saga/);
});
test("old hidden terms return on migration without changing the dictionary or meeting settings", async () => {
  let storage = "";
  const init = () =>
    createFlow({
      mode: () => "hybrid",
      detect: async () => [],
      request: async () => "",
      read: async () => "",
      append: async () => {},
      save: (text) => {
        storage = text;
      },
      load: () => storage,
    });
  init().setActive(["terms"]);
  const before = JSON.parse(storage);
  storage = JSON.stringify({ ...before, familiar: ["devops"] });
  const restarted = init();
  await restarted.receive(row(1, "Мы используем DevOps."));
  await restarted.receive(row(2, "Мы используем DevOps."));
  await restarted.receive({
    ...row(3, "Мы используем DevOps."),
    meeting_id: 89,
  });
  assert.equal(restarted.getSnapshot().results.length, 2);
  assert.deepEqual(JSON.parse(storage), before);
  assert.equal("markKnown" in restarted, false);
  assert.equal("familiar" in restarted.getSnapshot(), false);
});
test("явный вопрос о сокращении передаётся один раз", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  await flow.receive(row(1, "Что такое DDD?"));
  assert.equal(requests.length, 1);
});
test("при отмене не ждём зависший локальный анализ и не сохраняем превью", async () => {
  const { flow } = fixture("hybrid", () => new Promise(() => {}));
  const task = flow.receive(row(1, "Планируем перейти на Redis"));
  await tick();
  flow.cancel(88);
  assert.equal(
    await Promise.race([
      task.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 50)),
    ]),
    true,
  );
  assert.equal(flow.getSnapshot().busy, 0);
});
test("созвучные термины, часть слова, знакомая подстрока и адрес не передаются", async () => {
  const { flow, requests } = fixture("hybrid", async () => [
    "Kaf",
    "Kafka",
    "DevOps",
    "Example",
    "Выдумка",
    "dev",
  ]);
  await flow.receive(row(1, "Обсудили DevOps, Kafka и dev@Example.org"));
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests), /Kafka/);
});
test("превью после отмены не возвращается и не сохраняется в историю", async () => {
  let preview!: (s: string) => void;
  const flow = createFlow({
    mode: () => "hybrid",
    detect: async () => [],
    load: () => "",
    save: () => {},
    read: async () => "",
    append: async () => {},
    request: (_, __, ___, ____, _____, partial) => {
      preview = partial!;
      return new Promise(() => {});
    },
  });
  const task = flow.receive(row(1, "Что такое Kafka?"));
  await tick();
  preview("Короткое определение.");
  assert.equal(flow.getSnapshot().preview?.text, "Короткое определение.");
  flow.cancelLookup(flow.getSnapshot().pendingHints[0]);
  await task;
  preview("Опоздавший пример.");
  assert.equal(flow.getSnapshot().preview, undefined);
  assert.equal(flow.getSnapshot().results.length, 0);
});

test("перечисление в вопросе даёт два независимых поиска", async () => {
  const { flow, requests } = fixture("hybrid", async () => ["Kafka", "Redis"]);
  await flow.receive(row(1, "Что такое Kafka и Redis?"));
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests), /Kafka и Redis/);
});
test("обычные слова, домены и части URL не передаются как термины", async () => {
  const { flow, requests } = fixture("hybrid", async () => [
    "example.org",
    "index",
  ]);
  for (const [i, s] of [
    "Вернусь.",
    "Пообедаем.",
    "example.org",
    "Открываем https://example.org/index.html",
  ].entries())
    await flow.receive(row(i + 1, s));
  assert.equal(requests.length, 0);
});
test("завершение встречи закрывает подсказки и сохраняет остальные данные", async (t) => {
  const { flow, requests, saved } = fixture(
    "hybrid",
    async () => ["Kafka"],
    true,
  );
  t.after(() => flow.cancel(88));
  const job = flow.receive(row(1, "Рассмотрим Kafka"));
  await tick();
  flow.finishMeeting(88);
  await job;
  assert.equal(flow.getSnapshot().pendingHints.length, 0);
  await flow.receive(row(2, "Что такое Redis?"));
  assert.equal(requests.length, 1);
  assert.equal(saved.filter((e) => e.kind === "transcript").length, 2);
});
test("в облаке передаются фразы, ответ-список даёт отдельные пояснения, выдумки отбрасываются", async () => {
  const { flow, requests, answers } = fixture("cloud", async () => [], true);
  const job = flow.receive(row(1, "Планируем сравнить Kafka и Redis в мае."));
  await tick();
  answers[0]('["Kafka","Redis","Подмена"]');
  await tick();
  assert.equal(requests.length, 3);
  assert.deepEqual(
    flow.getSnapshot().pendingHints.map((l) => l.label),
    ["Kafka", "Redis"],
  );
  answers[1]("А");
  answers[2]("Б");
  await job;
});
test("обрыв многословного термина склеивается только внутри одного канала", async () => {
  const { flow, requests } = fixture("hybrid", async (text) =>
    text.includes("канареечный деплой") ? ["канареечный деплой"] : [],
  );
  await flow.receive(row(1, "Обсудим канареечный"));
  await flow.receive({ ...row(2, "Мы слушаем."), source: "microphone" });
  await flow.receive({ ...row(3, "деплой."), start_ms: 3900 });
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests), /канареечный деплой/);
});

test("короткая карточка запрашивает пример отдельно, только с выбранным контекстом", async () => {
  const { flow, requests, saved } = fixture("hybrid", async () => []);
  flow.setExampleOptions("Доставка книг");
  await flow.receive(row(1, "Про бюджет молчим. Что такое SOLID?"));
  const card = flow.getSnapshot().results[0];
  assert.doesNotMatch(card.text, /Например/);
  assert.equal(requests.length, 0);
  const n = saved.length;
  assert.equal(
    await flow.explainMore(card, "SOLID", new AbortController().signal),
    "Ответ",
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].handyHint, true);
  assert.match(JSON.stringify(requests[0]), /Доставка книг/);
  assert.match(JSON.stringify(requests[0]), /пример/i);
  assert.doesNotMatch(JSON.stringify(requests[0]), /бюджет|Тестовый участник/);
  assert.equal(saved.length, n);
  assert.equal(flow.getSnapshot().results.length, 1);
});
test("проектный обработчик получает только выбранный термин, а следующий шаг — его результат", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  flow.save({
    id: "mine",
    name: "Каталог",
    source: "both",
    steps: [
      {
        id: "a",
        name: "данные",
        kind: "webhook",
        url: "http://localhost:8001",
        dependsOn: [],
        show: false,
      },
      {
        id: "b",
        name: "пример",
        kind: "webhook",
        url: "http://localhost:8002",
        dependsOn: ["a"],
      },
    ],
  });
  flow.setExampleOptions("Каталог книг", "mine");
  await flow.receive(row(1, "Про бюджет молчим. Что такое SOLID?"));
  assert.equal(requests.length, 0);
  await flow.explainMore(
    flow.getSnapshot().results[0],
    "SOLID",
    new AbortController().signal,
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[0].original, "SOLID");
  assert.equal(requests[0].context, "Каталог книг");
  assert.equal(requests[0].trigger, "term_example");
  assert.ok(requests.every((r) => !("handyExample" in r)));
  assert.equal(
    requests[1].text,
    JSON.stringify({ choices: [{ message: { content: "Ответ" } }] }),
  );
  assert.doesNotMatch(JSON.stringify(requests), /бюджет|Тестовый участник/);
  assert.deepEqual(flow.getSnapshot().activeIds, ["terms"]);
});
test("внешняя ветка отменяет весь запуск примера в локальном режиме до первого шага", async () => {
  const { flow, requests } = fixture("local", async () => []);
  flow.save({
    id: "mixed",
    name: "mixed",
    source: "both",
    steps: [
      {
        id: "a",
        name: "local",
        kind: "webhook",
        url: "http://localhost:8001",
        dependsOn: [],
      },
      {
        id: "b",
        name: "remote",
        kind: "webhook",
        url: "https://example.org",
        allowExternal: true,
        dependsOn: ["a"],
      },
    ],
  });
  flow.setExampleOptions("", "mixed");
  await flow.receive(row(1, "SOLID"));
  const run = () =>
    flow.explainMore(
      flow.getSnapshot().results[0],
      "SOLID",
      new AbortController().signal,
    );
  await assert.rejects(run, /локальн/i);
  flow.remove("mixed");
  await assert.rejects(run, /сценарий/i);
  assert.equal(requests.length, 0);
});
test("для примера действуют отмена, смена режима, настроек и остановка встречи", async () => {
  for (const action of ["cancel", "switch", "options", "stop"]) {
    const { flow, requests, answers } = fixture("local", async () => [], true);
    await flow.receive(row(1, "SOLID"));
    const controller = new AbortController();
    const running = flow.explainMore(
      flow.getSnapshot().results[0],
      "SOLID",
      controller.signal,
    );
    const checked = assert.rejects(running, /отмен/i);
    await tick();
    assert.equal(requests.length, 1);
    if (action === "cancel") controller.abort();
    if (action === "switch")
      await flow.switchAssistant(88, async () => true, "hybrid");
    if (action === "options") flow.setExampleOptions("другой проект");
    if (action === "stop") flow.finishMeeting(88);
    answers[0]("Поздний пример");
    await checked;
  }
});
test("встроенный пример помечен во всех режимах, автоответы и поиск без метки", async () => {
  for (const mode of ["hybrid", "cloud", "local"] as const) {
    const { flow, requests } = fixture(mode, async () => []);
    await flow.receive(row(1, "SOLID"));
    await flow.searchTerm(row(2, "Kafka"), "Kafka");
    assert.ok(requests.length);
    assert.ok(requests.every((r) => !("handyExample" in r)));
    await flow.explainMore(
      flow.getSnapshot().results[0],
      "SOLID",
      new AbortController().signal,
    );
    assert.equal(requests[requests.length - 1].handyHint, true);
    assert.equal(requests[requests.length - 1].handyExample, true);
  }
});
test("миграция убирает автоматические примеры, старую привязку проекта и сохраняет знакомые слова", async () => {
  let storage = "";
  const requests: Record<string, unknown>[] = [];
  const init = () =>
    createFlow({
      load: () => storage,
      save: (s) => {
        storage = s;
      },
      mode: () => "hybrid",
      detect: async () => [],
      request: async (_, body) => {
        requests.push(body);
        return JSON.stringify({ choices: [{ message: { content: "Ответ" } }] });
      },
      append: async () => {},
      read: async () => "",
    });
  const f = init();
  f.save({
    id: "mine",
    name: "Свой",
    source: "both",
    steps: [
      {
        id: "a",
        name: "Шаг",
        kind: "webhook",
        url: "http://localhost:8001",
        dependsOn: [],
      },
    ],
  });
  f.setExampleOptions("Проект", "mine");
  f.setActive(["terms"]);
  assert.doesNotMatch(storage, /exampleContext|exampleScenarioId|Проект/);
  storage = JSON.stringify({
    ...JSON.parse(storage),
    hintStyle: "example",
    exampleContext: "Старый проект",
    exampleScenarioId: "mine",
  });
  const v = init();
  assert.equal(v.getSnapshot().exampleContext, "");
  assert.equal(v.getSnapshot().exampleScenarioId, "");
  assert.doesNotMatch(
    storage,
    /exampleContext|exampleScenarioId|Старый проект/,
  );
  await v.receive(row(1, "SOLID"));
  await v.explainMore(
    v.getSnapshot().results[0],
    "SOLID",
    new AbortController().signal,
  );
  assert.equal(requests.length, 1);
  assert.equal(requests[0].handyExample, true);
  assert.doesNotMatch(JSON.stringify(requests), /Старый проект|mine|localhost/);
  assert.equal(v.getSnapshot().hintStyle, "short");
  assert.equal("familiar" in v.getSnapshot(), false);
  assert.throws(() => v.setExampleOptions("a".repeat(1501)));
  v.setExampleOptions("");
  assert.equal(init().getSnapshot().exampleContext, "");
});

test("после 15 секунд пример продолжается и приходит ответ, зависший запрос ограничен только техническим таймаутом", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { flow, calls, answers } = fixture("local", async () => [], true);
  await flow.receive(row(1, "SOLID"));
  const card = flow.getSnapshot().results[0];
  const answer = flow.explainMore(card, "SOLID", new AbortController().signal);
  await Promise.resolve();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(16000);
  assert.equal(calls[0].signal?.aborted, false);
  assert.equal(calls[0].timeout, 120000);
  answers[0]("Подробный пример");
  assert.equal(await answer, "Подробный пример");
  const slow = flow.explainMore(card, "SOLID", new AbortController().signal);
  await Promise.resolve();
  t.mock.timers.tick(121000);
  assert.equal(calls[1].signal?.aborted, true);
  const detail = await slow;
  assert.match(detail, /^Пример из словаря[\s\S]*СБП/);
  assert.doesNotMatch(detail, /Пять принципов/);
  answers[1]("Опоздал");
  await Promise.resolve();
  assert.equal(flow.getSnapshot().results.length, 1);
  assert.equal(await slow, detail);
});
test("таймаут Rust даёт словарный пример либо предлагает повтор, другие ошибки видны", async () => {
  let error = "Помощник не успел подготовить пример. Повторите запрос.";
  const flow = createFlow({
    mode: () => "hybrid",
    detect: async () => [],
    request: async () => {
      throw Error(error);
    },
    append: async () => {},
    read: async () => "",
    load: () => "",
    save: () => {},
  });
  await flow.receive(row(1, "SOLID"));
  const example = (term: string) =>
    flow.explainMore(
      flow.getSnapshot().results[0],
      term,
      new AbortController().signal,
    );
  assert.match(await example("SOLID"), /Пример из словаря/);
  await assert.rejects(example("Неизвестный термин"), /Повторите запрос/);
  error = "Нет доступа к проекту";
  await assert.rejects(example("SOLID"), /Нет доступа к проекту/);
});

test("пример ситуации получает только выделенные фразы, не блокирует подсказки и ждёт дольше 15 секунд", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { flow, requests, answers, saved, calls } = fixture(
    "local",
    async () => [],
    true,
  );
  flow.setExampleOptions("Лишние сведения");
  await flow.receive(row(1, "Первая секретная фраза"));
  const selection = "Курьер приехал после закрытия.\nКак нам поступить?";
  const before = saved.length;
  const answer = flow.exampleForText(
    88,
    selection,
    new AbortController().signal,
  );
  await Promise.resolve();
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request.handyExample, true);
  assert.equal(request.handySituation, true);
  assert.equal(request.handyHint, true);
  const messages = request.messages as { content: string }[];
  assert.deepEqual(JSON.parse(messages[1].content), { text: selection });
  assert.doesNotMatch(
    JSON.stringify(request),
    /секретная|Лишние сведения|Тестовый участник/,
  );
  t.mock.timers.tick(16000);
  assert.equal(calls[0].signal?.aborted, false);
  assert.equal(saved.length, before);
  await flow.receive(row(2, "SOLID"));
  assert.match(flow.getSnapshot().results[0].text, /SOLID/);
  const now = saved.length;
  answers[0]("Пример доставки");
  assert.equal(await answer, "Пример доставки");
  assert.equal(saved.length, now);
  assert.equal(flow.getSnapshot().results.length, 1);
});
test("для ситуации действуют ограничения, отмена и остановка, без подмены словарём", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { flow, calls } = fixture("hybrid", async () => [], true);
  const controller = new AbortController();
  const send = (text: string) =>
    flow.exampleForText(88, text, controller.signal);
  await assert.rejects(send("   "));
  await assert.rejects(send("я".repeat(4001)));
  assert.equal(calls.length, 0);
  const abort = assert.rejects(send("я".repeat(4000)), /отмен/i);
  await Promise.resolve();
  controller.abort();
  await abort;
  assert.equal(calls[0].signal?.aborted, true);
  const run = () =>
    flow.exampleForText(88, "SOLID", new AbortController().signal);
  const timeout = assert.rejects(run(), /Повторите/);
  await Promise.resolve();
  t.mock.timers.tick(121000);
  await timeout;
  const stop = assert.rejects(run(), /отмен/i);
  await Promise.resolve();
  flow.finishMeeting(88);
  await stop;
  await assert.rejects(run());
});

test("spelling across ASR boundaries preserves both final Ps and the source turns", async () => {
  for (const pieces of [
    ["C. A!", "пи.", "Пи!"],
    ["си", "эй.", "пи-пи"],
    ["C A P P"],
    ["Си-эй-пи-пи"],
    ["C.A.", "P.P."],
  ]) {
    const { flow, requests, saved } = fixture("hybrid", async () => []);
    await Promise.all(pieces.map((text, i) => flow.receive(row(i + 1, text))));
    const cards = flow.getSnapshot().results;
    assert.equal(cards.length, 1, pieces.join(" / "));
    assert.match(cards[0].text, /^CAPP\nComputer-Aided Process Planning/u);
    assert.deepEqual(requests, []);
    assert.deepEqual(
      saved.filter((x) => x.kind === "transcript").map((x) => x.text),
      pieces,
    );
  }
});

test("a manufacturing expansion disambiguates spelling, never a standalone CAP", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  await flow.receive(row(1, "Речь про computer aided process planning."));
  assert.match(flow.getSnapshot().results[0]?.text ?? "", /CAPP/);
  await flow.receive(row(2, "CAP."));
  await Promise.all(
    ["C A", "Пи", "И!"].map((text, i) => flow.receive(row(i + 3, text))),
  );
  assert.equal(requests.length, 0);
  const other = fixture("hybrid", async () => ["CAP"]);
  await other.flow.receive(row(1, "Теорема CAP про распределённые системы."));
  assert.doesNotMatch(JSON.stringify(other.flow.getSnapshot().results), /CAPP/);
  assert.equal(other.requests.length, 1);
});

test("do not join letters across long gaps, different speakers or sources", async () => {
  for (const change of [
    { speaker_id: "b" },
    { source: "microphone" as const },
    { start_ms: 15000, end_ms: 16000 },
    { meeting_id: 89 },
  ]) {
    const { flow } = fixture("local", async () => []);
    await flow.receive(row(1, "C A."));
    await flow.receive({ ...row(2, "пи пи."), ...change });
    assert.doesNotMatch(JSON.stringify(flow.getSnapshot().results), /CAPP/);
  }
});

test("a new spelled identifier sends only the complete term for explanation", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  await Promise.all(
    ["эй", "би", "си", "ди"].map((text, i) => flow.receive(row(i + 1, text))),
  );
  assert.equal(requests.length, 1);
  const messages = requests[0].messages as { content: string }[];
  assert.deepEqual(JSON.parse(messages[1].content), {
    context: "",
    text: "ABCD",
  });
});

test("after CAD treat a noisy doubled ending as uncertain, offer CAPP without overwriting CAP", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  await flow.receive(row(1, "Системы CAD для проектирования."));
  await flow.receive(row(2, "Ди пи-пи."));
  await flow.receive(row(3, "CAP"));
  const cards = flow.getSnapshot().results;
  const card = cards[cards.length - 1];
  assert.match(card?.text ?? "", /возможно.*CAPP/u);
  assert.equal(requests.length, 0);
});
test("switching off hints discards buffered letters", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  await flow.receive(row(1, "Си эй."));
  flow.setActive([]);
  flow.setActive(["terms"]);
  await flow.receive(row(2, "Пи пи."));
  assert.equal(requests.length, 0);
  assert.equal(flow.getSnapshot().results.length, 0);
});
test("direct spoken questions about two letters still work", async () => {
  const { flow, requests } = fixture("hybrid", async () => []);
  await flow.receive(row(1, "Что такое ю икс?"));
  assert.match(JSON.stringify([requests, flow.getSnapshot().results]), /UX/);
});

test("a stray suffix after process planning is not a separate application, but a direct question remains searchable", async () => {
  const { flow, requests } = fixture("hybrid", async () => ["App"]);
  await flow.receive(row(1, "CAPP"));
  await flow.receive(row(2, "App."));
  assert.equal(requests.length, 0);
  await flow.receive(row(3, "Что такое App?"));
  assert.equal(requests.length, 1);
});

test("join an immediately repeated acronym ending only for a question by the same speaker", async () => {
  for (const [question, tail, overrides, expected] of [
    ["Как расшифровывается CAP?", "APP!", {}, true],
    ["Как расшифровывается CAP…", "APP", { speaker_id: "b" }, false],
    ["Как расшифровывается CAP…", "APP", { source: "microphone" }, false],
    ["Как расшифровывается CAP…", "APP", { start_ms: 5600 }, false],
    ["Мы обсуждали CAP", "APP", {}, false],
    ["Как расшифровывается CAP…", "App", {}, false],
    ["Как расшифровывается CAP…", "APP store", {}, false],
  ] as const) {
    const { flow, saved } = fixture("hybrid", async () => []);
    await flow.receive(row(1, question));
    assert.ok(
      !flow.getSnapshot().results.some((r) => r.text.startsWith("CAPP\n")),
    );
    await flow.receive({
      ...row(2, tail),
      start_ms: 5100,
      end_ms: 6300,
      ...overrides,
    });
    assert.equal(
      flow.getSnapshot().results.some((r) => r.text.startsWith("CAPP\n")),
      expected,
    );
    assert.deepEqual(
      saved.filter((r) => r.kind === "transcript").map((r) => r.text),
      [question, tail],
    );
    flow.cancel(88);
  }
});

test("manual recheck supplies a second reading and limited context only on request", async () => {
  const ids: number[] = [];
  const { flow, requests } = fixture(
    "hybrid",
    async () => [],
    false,
    async (line) => {
      ids.push(line.id);
      return "Термин QXYZ";
    },
  );
  await flow.receive(row(1, "Сейчас обсуждаем производство."));
  const line = row(2, "Поговорим о квикс.");
  await flow.receive(line);
  assert.equal(ids.length, 0);
  await flow.searchTerm(line, "квикс");
  assert.deepEqual(ids, [2]);
  const last = requests[requests.length - 1]!;
  assert.equal(last.handyManual, true);
  assert.match(JSON.stringify(last), /QXYZ/);
  assert.match(JSON.stringify(last), /производство/);
  assert.match(JSON.stringify(last), /квикс/);
  assert.doesNotMatch(JSON.stringify(last), /Тестовый участник/);
  flow.cancel(88);
});
test("uncertain transcription in an explicit question is rechecked once locally without granting cloud access", async () => {
  const ids: number[] = [];
  const { flow, requests } = fixture(
    "hybrid",
    async () => [],
    false,
    async (line) => {
      ids.push(line.id);
      return "Буквы QXYZ";
    },
  );
  await flow.receive(row(1, "Как расшифровывается КьюИкс?"));
  assert.deepEqual(ids, [1]);
  assert.ok(requests.length);
  assert.equal(requests[0].handyManual, undefined);
  assert.match(JSON.stringify(requests[0]), /QXYZ/);
  flow.cancel(88);
});
test("no audio falls back to selected words, cancellation prevents a late model request", async () => {
  const { flow, requests } = fixture(
    "hybrid",
    async () => [],
    false,
    async () => {
      throw Error("unavailable");
    },
  );
  await flow.searchTerm(row(1, "Тайна и тестовоеимя"), "тестовоеимя");
  assert.equal(requests.length, 1);
  assert.doesNotMatch(JSON.stringify(requests[0]), /Тайна/);
  flow.cancel(88);
  let finish!: (v: string) => void;
  const b = fixture(
    "hybrid",
    async () => [],
    false,
    () =>
      new Promise((done) => {
        finish = done;
      }),
  );
  const work = b.flow.searchTerm(row(1, "мэппинг"), "мэппинг");
  await tick();
  assert.equal(b.flow.getSnapshot().pendingHints.length, 1);
  b.flow.cancel(88);
  finish("mapping");
  await work;
  assert.equal(b.requests.length, 0);
});

test("an incorrect dictionary hit can still be rechecked manually, with one limited context", async () => {
  const calls: unknown[][] = [];
  const { flow, requests } = fixture(
    "hybrid",
    async () => [],
    false,
    async (...args) => {
      calls.push(args);
      return "Новое прочтение: ZXCV";
    },
  );
  await flow.receive(row(1, "Это старый контекст."));
  await flow.receive(row(2, "Рассматриваем изделие."));
  await flow.receive(row(3, "Готовим чертёж."));
  await flow.searchTerm(row(4, "CAD"), "CAD");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], true);
  assert.equal(calls[0][2], "Рассматриваем изделие. Готовим чертёж.");
  assert.match(JSON.stringify(requests[requests.length - 1]), /ZXCV/);
  flow.cancel(88);
});

test("automatic hints listen to system sound only, manual search still accepts the microphone", async () => {
  for (const mode of ["hybrid", "cloud", "local"] as const) {
    const seen: string[] = [];
    const { flow, requests, saved } = fixture(
      mode,
      async (text) => {
        seen.push(text);
        return ["Kafka"];
      },
      false,
      async (line) => {
        seen.push(line.text);
        return "";
      },
    );
    const mic = {
      ...row(1, "Что такое Kafka?"),
      source: "microphone" as const,
    };
    await flow.receive(mic);
    await flow.receive({ ...mic, id: 2, text: "SOLID" });
    await flow.suggestRecent(88);
    assert.equal(saved.filter((e) => e.kind === "transcript").length, 2);
    assert.equal(flow.getSnapshot().results.length, 0);
    assert.equal(requests.length, 0);
    assert.equal(seen.length, 0);
    await flow.searchTerm(mic, "Kafka");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].handyManual, true);
    await flow.receive(row(3, "SOLID"));
    assert.ok(
      flow.getSnapshot().results.some((r) => r.text.startsWith("SOLID\n")),
    );
    flow.cancel(88);
  }
});
test("ordinary words and nested candidates do not produce independent automatic jobs", async () => {
  const { flow, requests } = fixture("hybrid", async (text) =>
    [
      "Computer",
      "Computer Vision",
      "настройки",
      "инструментами",
      "правило",
      "компьютера",
    ].filter((w) => text.includes(w)),
  );
  await flow.receive(
    row(1, "Проверим настройки компьютера, правило работы с инструментами."),
  );
  await flow.receive(row(2, "Используем Computer Vision."));
  assert.deepEqual(
    requests.map(
      (r) => JSON.parse((r.messages as { content: string }[])[1].content).text,
    ),
    ["Computer Vision"],
  );
  await flow.searchTerm(row(3, "Настройки компьютера"), "компьютера");
  assert.equal(requests.length, 2);
  flow.cancel(88);
});
test("short engineering terms get immediate definitions, uncertain expansion is labelled", async () => {
  let checks = 0;
  const { flow, requests } = fixture(
    "hybrid",
    async () => {
      checks++;
      return [];
    },
    false,
    async () => {
      checks++;
      return "";
    },
  );
  for (const [i, text] of [
    "Computer Aided инжиниринг!",
    "ДВС",
    "МКЭ",
  ].entries())
    await flow.receive(row(i + 1, text));
  assert.equal(checks, 0);
  assert.equal(requests.length, 0);
  const cards = flow.getSnapshot().results.map((r) => r.text);
  assert.equal(cards.length, 3);
  assert.match(cards[0], /CAE\n.*[Вв]озможно.*Computer-Aided Engineering/);
  assert.match(cards[1], /ДВС\nДвигатель внутреннего сгорания/);
  assert.match(cards[2], /МКЭ\nМетод конечных элементов/);
  flow.cancel(88);
});
test("a clear unknown initialism skips detection and speech recheck and is sent once", async () => {
  let checks = 0;
  const { flow, requests } = fixture(
    "hybrid",
    async () => {
      checks++;
      return [];
    },
    false,
    async () => {
      checks++;
      return "";
    },
  );
  await flow.receive(row(1, "ZXPL."));
  await flow.receive(row(2, "ZXPL."));
  assert.equal(checks, 0);
  assert.equal(requests.length, 1);
  flow.cancel(88);
});
test("ambiguous engineering readings require relevant context and never leak prompt labels", async () => {
  const { flow, requests, answers } = fixture("hybrid", async () => [], true);
  const work = flow.receive(row(1, "КЕ."));
  await tick();
  if (answers.length) answers[0]("secondReading — повторное распознавание");
  await work;
  assert.ok(
    !flow
      .getSnapshot()
      .results.some(
        (r) => r.text.includes("secondReading") || r.text.startsWith("CAE"),
      ),
  );
  await flow.receive(row(2, "Про инженерную систему КЕ."));
  assert.match(
    flow
      .getSnapshot()
      .results.filter((r) => r.status === "ok")
      .map((r) => r.text)
      .join(" "),
    /CAE/,
  );
  flow.cancel(88);
});

test("cloud validates several definitions against speech in one request", async () => {
  const { flow, requests, answers } = fixture("cloud", async () => [], true);
  const work = flow.receive(row(1, "Сравниваем Kafka и Redis на компьютере."));
  await tick();
  answers[0](
    JSON.stringify([
      { term: "Kafka", definition: "Платформа потоковой обработки событий." },
      { term: "Redis", definition: "Хранилище в памяти." },
      { term: "Подмена", definition: "Лишнее." },
      { term: "компьютере", definition: "Лишнее." },
    ]),
  );
  await tick();
  assert.equal(requests.length, 1);
  assert.deepEqual(
    flow
      .getSnapshot()
      .results.map((x) => x.text)
      .sort(),
    [
      "Kafka\nПлатформа потоковой обработки событий.",
      "Redis\nХранилище в памяти.",
    ],
  );
  await work;
  flow.cancel(88);
});
test("control words never replace the requested term", async () => {
  const { flow, requests, answers } = fixture("hybrid", async () => [], true);
  const work = flow.receive(row(1, "Что такое ZXQA?"));
  await tick();
  assert.equal(requests.length, 1);
  answers[0]("secondReading — вторая версия записи.");
  await work;
  assert.equal(
    flow.getSnapshot().results.filter((r) => r.status === "ok").length,
    0,
  );
  flow.cancel(88);
});
test("engineering sounds require a relevant cue", async () => {
  const { flow } = fixture("hybrid", async () => []);
  await flow.receive(row(1, "Задайте значение КЕ."));
  assert.ok(!flow.getSnapshot().results.some((r) => r.text.startsWith("CAE")));
  await flow.receive(row(2, "Используем КАЕ-систему для расчётов."));
  assert.match(
    flow
      .getSnapshot()
      .results.map((r) => r.text)
      .join(" "),
    /CAE\n.*Computer-Aided Engineering/,
  );
  flow.cancel(88);
});

test("archive distinguishes recognition, detection, waiting and explanation without raw audio", async () => {
  const { flow, saved } = fixture("hybrid", async () => ["Kafka"]);
  await flow.receive(row(1, "Мы настраиваем Kafka."));
  const transcript = saved.find((r) => r.kind === "transcript")!;
  const result = saved.find((r) => r.kind === "result")!;
  assert.equal(typeof transcript.receivedAt, "number");
  assert.equal(result.hintMode, "hybrid");
  assert.equal(result.hintRoute, "separate");
  const stages = [
    transcript.receivedAt,
    result.candidateAt,
    result.startedAt,
    result.explainAt,
    result.at,
  ];
  assert.ok(
    stages.every(
      (v, i) => typeof v === "number" && (!i || v >= Number(stages[i - 1])),
    ),
  );
  flow.cancel(88);
});
test("common words alone never start automatic detection in either mode", async () => {
  for (const mode of ["hybrid", "cloud"] as const) {
    let count = 0;
    const { flow, requests } = fixture(mode, async () => {
      count++;
      return [];
    });
    await flow.receive(row(1, "Computer."));
    assert.equal(count, 0);
    assert.equal(requests.length, 0);
    flow.cancel(88);
  }
});

test("spoken SOLID with Russian case endings uses the stored definition only for hints", async () => {
  const { flow, requests, saved } = fixture("hybrid", async () => ["Солида"]);
  await flow.receive(row(1, "Расскажи о принципах Солида."));
  assert.equal(requests.length, 0);
  assert.match(flow.getSnapshot().results[0].text, /SOLID\nПять принципов/);
  assert.equal(
    saved.find((x) => x.kind === "transcript")?.text,
    "Расскажи о принципах Солида.",
  );
  flow.cancel(88);
});
