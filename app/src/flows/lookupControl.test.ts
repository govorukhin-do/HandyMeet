import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlow, type Adapters } from "./engine.ts";
import type { Line } from "./types.ts";

const tick = () => new Promise((done) => setTimeout(done, 0));
const row = (id: number, text: string): Line => ({
  id,
  text,
  meeting_id: 42,
  speaker_id: "one",
  speaker_name: "Гость",
  source: "system",
  start_ms: id * 1000,
  end_ms: id * 1000 + 750,
});
function mock() {
  const calls: {
    body: Record<string, unknown>;
    signal?: AbortSignal;
    answer: (text: string) => void;
  }[] = [];
  const entries: Record<string, unknown>[] = [];
  const request: Adapters["request"] = async (
    _url,
    body,
    _external,
    _timeout,
    signal,
  ) =>
    new Promise<string>((resolve) =>
      calls.push({
        body,
        signal,
        answer: (text) =>
          resolve(
            JSON.stringify({ choices: [{ message: { content: text } }] }),
          ),
      }),
    );
  const flow = createFlow({
    load: () => "",
    save: () => {},
    request,
    append: async (_, entry) => {
      entries.push(entry);
    },
    read: async () => "",
  });
  const pending = () => flow.getSnapshot().pendingHints;
  return { flow, calls, entries, pending };
}
test("Крестик отменяет активный поиск, игнорирует поздний ответ и повтор в этой встрече", async (t) => {
  const { flow, calls, pending } = mock();
  t.after(() => flow.cancel(42));
  const a = flow.receive(row(1, "Что такое бэкпрешер?"));
  const b = flow.receive(row(2, "Что такое векторизация?"));
  await tick();
  assert.equal(calls.length, 2);
  const [one, two] = pending();
  flow.cancelLookup(one);
  assert.equal(calls[0].signal?.aborted, true);
  assert.equal(calls[1].signal?.aborted, false);
  assert.deepEqual(pending(), [two]);
  calls[0].answer("Поздний ответ");
  calls[1].answer("Векторизация");
  await Promise.all([a, b]);
  assert.deepEqual(
    flow.getSnapshot().results.map((r) => r.text),
    ["Векторизация"],
  );
  await flow.receive(row(3, "Бэкпрешер."));
  assert.equal(calls.length, 2);
  const selected = flow.searchTerm(row(3, "Бэкпрешер."), "Бэкпрешер");
  await tick();
  assert.equal(calls.length, 3);
  calls[2].answer("Новый ответ");
  await selected;
  const next = flow.receive({ ...row(1, "Бэкпрешер."), meeting_id: 43 });
  await tick();
  assert.equal(calls.length, 4);
  calls[3].answer("Новый звонок");
  await next;
});
test("В очереди отменяется только выбранный термин, ручной запрос обходит оба занятых места", async (t) => {
  const { flow, calls, pending } = mock();
  t.after(() => flow.cancel(42));
  const tasks = ["Шардинг", "Фрагментация", "Сегментация", "Полиморфизм"].map(
    (s, i) => flow.receive(row(i + 1, s)),
  );
  await tick();
  assert.equal(calls.length, 2);
  flow.cancelLookup(pending()[2]);
  assert.deepEqual(
    pending().map((x) => x.id),
    [1, 2, 4],
  );
  const m = flow.searchTerm(
    row(5, "Уточнить пакетирование данных"),
    "пакетирование",
  );
  await tick();
  assert.equal(calls.length, 3);
  calls[2].answer("Пакетирование");
  await m;
  calls[1].answer("Вторая");
  await tick();
  assert.equal(calls.length, 4);
  assert.match(JSON.stringify(calls[3].body), /Полиморфизм/);
  calls[3].answer("Четвёртая");
  calls[0].answer("Первая");
  await Promise.all(tasks);
  assert.equal(pending().length, 0);
});
test("Выделение в обычной встрече передаёт только выделенное, сохраняет привязку и не включает автопоиск", async (t) => {
  const { flow, calls, pending, entries } = mock();
  t.after(() => flow.cancel(42));
  flow.setActive([]);
  const line = row(1, "Обсудить отдельно механизм сжатия архива");
  await flow.receive(line);
  const task = flow.searchTerm(line, "механизм сжатия");
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(pending()[0].label, "механизм сжатия");
  assert.doesNotMatch(
    JSON.stringify(calls[0].body),
    /Обсудить отдельно|архива/,
  );
  assert.match(JSON.stringify(calls[0].body), /механизм сжатия/);
  calls[0].answer("Сжатие уменьшает объём данных");
  await task;
  assert.deepEqual(flow.getSnapshot().activeIds, []);
  assert.equal(entries.filter((e) => e.kind === "transcript").length, 1);
  assert.equal(flow.getSnapshot().results[0].utteranceId, 1);
  assert.equal(flow.getSnapshot().results[0].original, line.text);
  await flow.searchTerm(row(2, "Для работы нужен SOLID"), "SOLID");
  assert.equal(calls.length, 1);
  assert.match(flow.getSnapshot().results[1].text, /SOLID/);
});
test("Слова-паразиты, обрывки и одиночное название профессии не создают ложных подсказок", async (t) => {
  const { flow, calls } = mock();
  t.after(() => flow.cancel(42));
  const tasks = [
    "Например.",
    "Мг.",
    "Мм-м.",
    "Подумаю.",
    "Пример.",
    "Открытая.",
    "Аналитик.",
    "Завершаю.",
    "О писателе или о книге?",
  ].map((s, i) => flow.receive(row(i + 1, s)));
  await tick();
  assert.equal(calls.length, 0);
  await Promise.all(tasks);
  const question = flow.receive(row(12, "Что такое аналитик?"));
  await tick();
  assert.equal(calls.length, 1);
  calls[0].answer("Ответ");
  await question;
});

test("Ручной выбор заменяет автоматический поиск того же термина", async (t) => {
  const { flow, calls, pending } = mock();
  t.after(() => flow.cancel(42));
  const line = row(1, "Что такое токенизация?");
  const auto = flow.receive(line);
  await tick();
  const manual = flow.searchTerm(line, "токенизация");
  await tick();
  assert.equal(pending().length, 1);
  assert.ok(calls[0].signal?.aborted);
  calls[1].answer("Ручной результат");
  await Promise.all([manual, auto]);
  assert.equal(flow.getSnapshot().results.length, 1);
});
test("Фоновый анализ пропускает устаревшие фразы, сохраняя весь текст", async (t) => {
  const { flow, calls, entries } = mock();
  t.after(() => flow.cancel(42));
  const first = flow.receive(row(1, "Перенесём всё на понедельник"));
  await tick();
  const requests = [
    first,
    flow.receive(row(2, "Надо решить к среде")),
    flow.receive(row(30, "Отправим документы к пятнице")),
  ];
  await tick();
  calls[0].answer("[SKIP]");
  await tick();
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(calls[1].body), /пятнице/);
  calls[1].answer("[SKIP]");
  await Promise.all(requests);
  assert.equal(entries.filter((e) => e.kind === "transcript").length, 3);
});
