import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlow } from "./engine.ts";
import type { Line } from "./types.ts";

const line: Line = {
  id: 1,
  meeting_id: 5,
  source: "microphone",
  speaker_name: "Я",
  speaker_id: "m",
  text: "Как расшифровывается термин XYZ?",
  start_ms: 1000,
  end_ms: 3000,
};

function fixture() {
  const replies: ((text: string) => void)[] = [];
  const flow = createFlow({
    request: () => new Promise<string>((done) => replies.push(done)),
    read: async () => "",
    append: async () => {},
    load: () => "",
    save: () => {},
  });
  flow.setActive(["terms"]);
  const pending = () => flow.getSnapshot().pendingHints;
  return { flow, pending, replies };
}

const tick = () => new Promise((done) => setTimeout(done, 0));
const answer = (content: string) =>
  JSON.stringify({ choices: [{ message: { content } }] });

test("named requests are visible while waiting but local dictionary hits never queue", async (t) => {
  const { flow, pending, replies } = fixture();
  t.after(() => flow.cancel(5));
  const second = { ...line, id: 2, text: "Что такое квантование?" };
  const firstRun = flow.receive(line);
  const secondRun = flow.receive(second);
  await flow.receive({ ...line, id: 3, text: "Вебхук" });
  assert.equal(replies.length, 2);
  assert.deepEqual(pending(), [
    { ...line, label: "XYZ" },
    { ...second, label: "квантование" },
  ]);
  replies[0](answer("Объяснение"));
  await firstRun;
  await tick();
  assert.deepEqual(pending(), [{ ...second, label: "квантование" }]);
  replies[1](answer("[SKIP]"));
  await secondRun;
  assert.deepEqual(pending(), []);
  assert.equal(flow.getSnapshot().results.length, 2);
});

test("hint lookup belongs to its own meeting and clears on error and cancellation", async (t) => {
  const { flow, pending, replies } = fixture();
  t.after(() => flow.setActive([]));
  const other = { ...line, meeting_id: 6 };
  const first = flow.receive(line);
  const second = flow.receive(other);
  await tick();
  assert.deepEqual(pending(), [
    { ...line, label: "XYZ" },
    { ...other, label: "XYZ" },
  ]);
  replies[0]("invalid JSON");
  await first;
  assert.equal(flow.getSnapshot().results[0].status, "error");
  assert.deepEqual(pending(), [{ ...other, label: "XYZ" }]);
  flow.cancel(6);
  await second;
  assert.deepEqual(pending(), []);
});

test("neither replay nor unrelated workflows trigger a live hint", async (t) => {
  const { flow, pending, replies } = fixture();
  t.after(() => flow.cancel(5));
  const archive = flow.replay(5, [line]);
  await tick();
  assert.equal(replies.length, 1);
  assert.deepEqual(pending(), []);
  replies[0](answer("Из архива"));
  await archive;
  flow.save({
    id: "test",
    name: "Другое",
    source: "both",
    steps: [
      {
        id: "send",
        name: "Отправить",
        kind: "webhook",
        url: "http://localhost:8000/",
        dependsOn: [],
      },
    ],
  });
  flow.setActive(["test"]);
  const live = flow.receive(line);
  await tick();
  assert.equal(replies.length, 2);
  assert.deepEqual(pending(), []);
  replies[1]("ok");
  await live;
});
test("A direct question bypasses ordinary speech and shows the full queue, including split and repeated questions", async (t) => {
  const { flow, replies, pending } = fixture();
  t.after(() => flow.cancel(5));
  const send = (id: number, text: string) =>
    flow.receive({ ...line, id, text });
  const background = send(1, "Мы отправили посылку во вторник");
  await tick();
  const tasks = [
    send(2, "Надо проверить всё до пятницы"),
    send(3, "Что такое шардирование?"),
    send(4, "Мутация что такое?"),
    send(5, "Что такое шардирование?"),
  ];
  await tick();
  assert.equal(
    replies.length,
    3,
    "one background and two independent term requests",
  );
  assert.deepEqual(
    pending().map((l) => l.id),
    [1, 3, 4],
  );
  await send(6, "Вебхук");
  assert.match(flow.getSnapshot().results[0].text, /Webhook/);
  replies[1](answer("Объяснение"));
  await tick();
  assert.equal(replies.length, 3);
  assert.deepEqual(
    pending().map((l) => l.id),
    [1, 4],
  );
  flow.cancel(5);
  await Promise.all([background, ...tasks]);
  assert.deepEqual(pending(), []);
  assert.equal(replies.length, 3);
});
test("Drop pending terms immediately when changing active scenarios", async (t) => {
  const { flow, replies, pending } = fixture();
  t.after(() => flow.cancel(5));
  const requests = [line, { ...line, id: 2, text: "ABCD что такое?" }].map(
    (l) => flow.receive(l),
  );
  await tick();
  assert.equal(replies.length, 2);
  assert.equal(pending().length, 2);
  flow.setActive([]);
  await Promise.all(requests);
  assert.deepEqual(pending(), []);
});

test("Compact term labels include actual question patterns, not general conversation", async () => {
  const { lookupTerm } = await import("./lookupTerms.ts");
  for (const [text, label] of [
    ["РПА что такое?", "РПА"],
    ["Coach day.", "Coach day"],
    ["Что такое метод Шардинг?", "Шардинг"],
    ["Как расшифровывается термин XYZ?", "XYZ"],
    ["Бизнес-трансформация.", "Бизнес-трансформация"],
    ["Машинное обучение", "Машинное обучение"],
  ])
    assert.equal(lookupTerm(text), label);
  for (const text of [
    "Мы отправили посылку во вторник",
    "Что это такое?",
    "Как расшифровывается каждая буква?",
    "Что такое метод?",
    "Конечно.",
    "Хорошо, спасибо",
    "Okay.",
  ])
    assert.equal(lookupTerm(text), undefined, text);
});
test("Pending labels clear even if an assistant switch has not finished", async () => {
  const { flow, pending, replies } = fixture();
  let release!: (ready: boolean) => void;
  const change = flow.switchAssistant(
    5,
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
  );
  const waiting = flow.receive(line);
  await tick();
  try {
    assert.equal(pending().length, 1);
    flow.cancel(5);
    assert.equal(pending().length, 0);
    assert.equal(replies.length, 0);
  } finally {
    release(true);
    await Promise.all([waiting, change]);
  }
});
