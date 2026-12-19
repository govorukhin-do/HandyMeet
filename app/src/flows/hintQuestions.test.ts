import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlow } from "./engine.ts";
import type { Line } from "./types.ts";

test("Повторный прямой вопрос о термине заново показывает карточку, обычное упоминание её не дублирует", async () => {
  const { flow, requests } = fixture();
  for (const [i, text] of [
    "РПА",
    "РПА",
    "РПА что такое?",
    "Что такое РПА?",
  ].entries()) {
    await flow.receive({
      ...prefix,
      id: i + 1,
      start_ms: i * 5000,
      end_ms: i * 5000 + 1500,
      text,
    });
  }
  assert.deepEqual(
    flow.getSnapshot().results.map((r) => r.utteranceId),
    [1, 3, 4],
  );
  assert.equal(requests.length, 0);
});
const prefix: Line = {
  id: 1,
  meeting_id: 5,
  source: "system",
  speaker_id: "me",
  speaker_name: "Я",
  text: "Что такое метод?",
  start_ms: 24_000,
  end_ms: 26_070,
};
const name: Line = {
  ...prefix,
  id: 2,
  text: "Райс.",
  start_ms: 26_224,
  end_ms: 27_350,
};
function fixture() {
  const requests: Record<string, unknown>[] = [];
  const entries: Record<string, unknown>[] = [];
  const flow = createFlow({
    load: () => "",
    save: () => {},
    read: async () => "",
    append: async (_, entry) => {
      entries.push(entry);
    },
    request: async (_, body) => {
      requests.push(body);
      return JSON.stringify({ choices: [{ message: { content: "[SKIP]" } }] });
    },
  });
  flow.setActive(["terms"]);
  const messages = () =>
    requests.map((body) =>
      JSON.parse((body.messages as { content: string }[])[1].content),
    );
  return { flow, requests, entries, messages };
}

test("Когда вопрос «Что такое метод?» отделён от «Райс.» паузой 154 мс, нужна одна локальная подсказка RICE вместо определения слова «метод»", async () => {
  const { flow, requests, entries } = fixture();
  await flow.receive(prefix);
  assert.equal(requests.length, 0);
  assert.equal(flow.getSnapshot().results.length, 0);
  await flow.receive(name);
  const { results, pendingHints } = flow.getSnapshot();
  assert.equal(requests.length, 0);
  assert.deepEqual(pendingHints, []);
  assert.equal(results.length, 1);
  assert.match(
    results[0].text,
    /^RICE\n.*приоритет.*Reach.*Impact.*Confidence.*Effort/s,
  );
  assert.equal(results[0].utteranceId, name.id);
  assert.equal(results[0].original, name.text);
  assert.deepEqual(
    entries.filter((e) => e.kind === "transcript").map((e) => e.text),
    [prefix.text, name.text],
  );
});

test("Неизвестное название и короткий вопрос идут одним запросом, параллельная программа получает исходные две реплики", async () => {
  const { flow, requests } = fixture();
  flow.save({
    id: "observer",
    name: "Проверка",
    source: "both",
    steps: [
      {
        kind: "webhook",
        id: "copy",
        name: "Копия",
        url: "http://localhost:3000/test",
        dependsOn: [],
      },
    ],
  });
  flow.setActive(["terms", "observer"]);
  const extra = { ...name, text: "MoSCoW." };
  await Promise.all([flow.receive(prefix), flow.receive(extra)]);
  const chat = requests.filter((x) => x.messages);
  assert.equal(chat.length, 1);
  const payload = JSON.parse(
    (chat[0].messages as { content: string }[])[1].content,
  );
  assert.match(payload.text, /Что такое метод MoSCoW/u);
  assert.equal(payload.original, extra.text);
  assert.deepEqual(
    requests.filter((x) => !x.messages).map((x) => x.text),
    [prefix.text, extra.text],
  );
});

test("Синтезированное «метод Райз» предполагает RICE, а RISE и фамилия не изменяются", async () => {
  const { flow, requests } = fixture();
  await flow.receive({ ...name, text: "Что такое метод Райз?" });
  assert.equal(requests.length, 0);
  const [row] = flow.getSnapshot().results;
  assert.match(row.text, /RICE\nВозможно.*Reach.*Effort/s);
  assert.equal(row.original, "Что такое метод Райз?");
});

test("Приоритеты по RICE получают локальную карточку с кратким режимом, фамилия и слово rice в английской фразе не подменяются", async () => {
  for (const text of [
    "Метод Райс",
    "Что такое метод? Райс.",
    "Оценка задач по RICE",
    "Приоритизация по Райс",
    "RICE",
    "Что такое метод R.I.C.E.?",
  ]) {
    const { flow, requests } = fixture();
    assert.equal(flow.getSnapshot().hintStyle, "short");
    await flow.receive({ ...name, text });
    const result = flow.getSnapshot().results[0];
    assert.match(result?.text ?? "", /^RICE\n/, text);
    assert.doesNotMatch(result.text, /Например/);
    assert.equal(requests.length, 0);
  }
  for (const text of [
    "Кондолиза Райс.",
    "Rice University",
    "Эрик Райс",
    "Райз.",
    "Метод RISE.",
    "Райс.",
    "I like rice.",
  ]) {
    const { flow } = fixture();
    await flow.receive({ ...name, text });
    assert.equal(flow.getSnapshot().results.length, 0, text);
  }
});

test("Вопрос не переносится на другого говорящего, аудиоканал, встречу или длинную паузу", async () => {
  for (const patch of [
    { speaker_id: "other" },
    { source: "microphone" as const },
    { meeting_id: 8 },
    { start_ms: 39_000 },
    { start_ms: 1500 },
  ]) {
    const { flow, messages } = fixture();
    await flow.receive(prefix);
    await flow.receive({ ...name, text: "MoSCoW", ...patch });
    assert.deepEqual(
      messages().map((m) => m.text),
      "source" in patch ? [] : ["MoSCoW"],
    );
    if (!("source" in patch)) assert.equal(messages()[0].context, "");
  }
});

test("При отмене, смене помощника и выключении подсказок обрывок не попадает в следующие запросы", async () => {
  for (const state of ["cancel", "switch", "off"]) {
    const { flow, messages } = fixture();
    await flow.receive(prefix);
    if (state === "cancel") flow.cancel(5);
    if (state === "switch") await flow.switchAssistant(5, async () => true);
    if (state === "off") {
      flow.setActive([]);
      flow.setActive(["terms"]);
    }
    await flow.receive({ ...name, text: "MoSCoW" });
    assert.deepEqual(
      messages().map((m) => m.text),
      ["MoSCoW"],
    );
    assert.equal(messages()[0].context, "");
  }
});

test("Повторный анализ склеивает вопрос только внутри своего запуска и не меняет живые реплики", async () => {
  const { flow, requests } = fixture();
  await flow.replay(5, [name, prefix]);
  assert.equal(requests.length, 0);
  assert.equal(flow.getSnapshot().results[0].replay, true);
  await flow.replay(5, [prefix]);
  await flow.replay(5, [name]);
  assert.equal(flow.getSnapshot().results.length, 1);
  assert.equal(requests.length, 1);
});

test("Поддакивания, паузы и пустые вопросы не тратят лимит. Известные слова и отдельные названия проходят", async () => {
  const { flow, requests, messages } = fixture();
  for (const [id, text] of [
    "Да.",
    "Ну да, да.",
    "Ага",
    "Угу.",
    "Понятно.",
    "Спасибо.",
    "Хорошо!",
    "Э-э…",
    "М-м-м.",
    "До свидания!",
    "…",
    "Что такое?",
    "Что за подход?",
    "Метод.",
  ].entries()) {
    await flow.receive({ ...prefix, id: id + 1, text });
  }
  assert.equal(requests.length, 0);
  await flow.receive({ ...name, id: 20, text: "Вебхук." });
  assert.match(flow.getSnapshot().results[0].text, /Webhook/);
  flow.setDictionary("да = DA | Мой термин");
  await flow.receive({ ...name, id: 21, text: "Да." });
  assert.match(flow.getSnapshot().results[1].text, /Мой термин/);
  await flow.receive({ ...name, id: 22, text: "OKR" });
  assert.equal(messages()[0].text, "OKR");
  assert.equal(messages()[0].context, "");
});

test("Новый самостоятельный вопрос не склеивается с обрывком. Короткое уточнение сохраняет ближайший контекст", async () => {
  const { flow, messages } = fixture();
  await flow.receive(prefix);
  await flow.receive({ ...name, text: "Что такое OKR?" });
  await flow.receive({ ...name, id: 3, text: "Как расшифровывается?" });
  assert.deepEqual(
    messages().map((m) => m.text),
    ["Что такое OKR?", "Как расшифровывается?"],
  );
  assert.match(messages()[1].context, /OKR/);
});

test("Собственное определение Райс сохраняет приоритет", async () => {
  const { flow, requests } = fixture();
  flow.setDictionary("райс = Rice | Моё объяснение");
  await flow.receive(prefix);
  await flow.receive(name);
  assert.equal(requests.length, 0);
  assert.match(flow.getSnapshot().results[0].text, /Моё объяснение/);
});

test("Фонетические варианты CAD дают одну карточку", async () => {
  for (const first of [
    "Что означает кад?",
    "Что значит кат?",
    "Что такое кэд?",
    "Как расшифровывается КАД?",
  ]) {
    const { flow, requests } = fixture();
    await flow.receive({ ...prefix, text: first });
    const [row] = flow.getSnapshot().results;
    assert.match(
      row?.text ?? "",
      /^CAD\nВозможно.*Computer-Aided Design.*проектирование/s,
      first,
    );
    assert.equal(row.original, first);
    await flow.receive({ ...name, text: "То есть кэд?" });
    await flow.receive({ ...name, id: 3, text: "CAD." });
    assert.equal(flow.getSnapshot().results.length, 1);
    assert.equal(requests.length, 0);
  }
});

test("Включение подсказок подхватывает недавний локальный термин без передачи старых реплик модели", async () => {
  const { flow, requests, entries } = fixture();
  flow.setActive([]);
  await flow.receive({ ...prefix, text: "Что означает кад?" });
  await flow.receive({ ...name, text: "Частный разговор" });
  assert.equal(flow.getSnapshot().results.length, 0);
  flow.setActive(["terms"]);
  await flow.suggestRecent(prefix.meeting_id);
  assert.match(flow.getSnapshot().results[0]?.text ?? "", /^CAD\n/);
  assert.equal(entries.filter((e) => e.kind === "transcript").length, 2);
  await flow.receive({ ...name, id: 3, text: "CAD." });
  assert.equal(flow.getSnapshot().results.length, 1);
  assert.equal(requests.length, 0);
});

test("Давний вопрос и неизвестные слова из обычной встречи не пересылаются при включении", async () => {
  const { flow, requests } = fixture();
  flow.setActive([]);
  await flow.receive({ ...prefix, text: "CAD." });
  await flow.receive({
    ...name,
    text: "Что такое пример?",
    start_ms: 90000,
    end_ms: 91000,
  });
  flow.setActive(["terms"]);
  await flow.suggestRecent(prefix.meeting_id);
  assert.equal(flow.getSnapshot().results.length, 0);
  assert.equal(requests.length, 0);
});
