import { test } from "node:test";
import assert from "node:assert/strict";
import { createFlow, type Adapters } from "./engine.ts";
import {
  validateScenario,
  meetingSummaryFocus,
  hints,
  cloneScenario,
  isHintScenario,
  isBuiltIn,
  type Line,
  type Scenario,
  type Step,
  type FlowResult,
} from "./types.ts";
import { defaultDictionary, glossary } from "./glossary.ts";

test("only selected custom scenarios contribute to this recording's notes", () => {
  const a = { ...hints, id: "a", summaryFocus: " Risks " };
  const b = { ...a, id: "b", summaryFocus: "Next meeting" };
  const builtin = { ...hints, summaryFocus: "Ignored" };
  assert.equal(meetingSummaryFocus([]), "");
  assert.equal(meetingSummaryFocus([builtin, a, b, { ...a, id: "c" }]), "Risks\nNext meeting");
  assert.equal(meetingSummaryFocus([b]), "Next meeting");
  assert.throws(() => validateScenario({ ...a, summaryFocus: "x".repeat(401) }));
});

const line: Line = {
  id: 1,
  meeting_id: 5,
  source: "system",
  speaker_name: "Гость",
  speaker_id: "r",
  text: "Берём ивент сорсинг.",
  start_ms: 1000,
  end_ms: 3000,
};
const hook = (id: string, dependsOn: string[] = []): Step => ({
  id,
  name: id,
  kind: "webhook",
  url: "http://localhost:3101/" + id,
  dependsOn,
});
const recipe = (...steps: Step[]): Scenario => ({
  id: "demo",
  name: "Демо",
  source: "system",
  steps,
});
function fixture(request: Adapters["request"] = async (url) => url) {
  const entries: Array<Record<string, unknown>> = [];
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let config = "";
  const deps: Adapters = {
    request: (url, body, ...rest) => {
      calls.push({ url, body });
      return request(url, body, ...rest);
    },
    append: async (_, entry) => {
      entries.push(entry);
    },
    read: async () => entries.map((e) => JSON.stringify(e)).join("\n") + "\n{",
    load: () => config,
    save: (text) => {
      config = text;
    },
  };
  const flow = createFlow(deps);
  const setup = (scenario: Scenario) => {
    flow.save(scenario);
    flow.setActive([scenario.id]);
  };
  return { flow, calls, entries, setup, deps };
}
test("Подсказки включены по умолчанию и при обновлении пустого выбора, явный сброс сохраняется", () => {
  const { flow, deps } = fixture();
  const { scenarios, dictionary } = flow.getSnapshot();
  deps.save(JSON.stringify({ scenarios, dictionary, activeIds: [] }));
  const upgraded = createFlow(deps);
  assert.deepEqual(upgraded.getSnapshot().activeIds, ["terms"]);
  upgraded.setActive([]);
  assert.deepEqual(createFlow(deps).getSnapshot().activeIds, []);
  deps.save(
    JSON.stringify({ scenarios, dictionary, activeIds: ["ajtb-interview"] }),
  );
  assert.deepEqual(createFlow(deps).getSnapshot().activeIds, [
    "ajtb-interview",
  ]);
  deps.save("invalid");
  assert.deepEqual(createFlow(deps).getSnapshot().activeIds, []);
});
function deferred() {
  let resolve!: (s: string) => void;
  const promise = new Promise<string>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}
test("Изменять и удалять можно только копии встроенных сценариев", () => {
  const { flow, deps } = fixture();
  for (const source of flow.getSnapshot().scenarios) {
    assert.throws(
      () => flow.save({ ...source, name: "Заменить оригинал" }),
      source.id,
    );
    assert.throws(() => flow.remove(source.id), source.id);
  }
  assert.equal(deps.load(), "");
});

test("Изменённое интервью сохраняется как активная копия, а штатное доступно отдельно", () => {
  const { flow, deps } = fixture();
  const original = flow
    .getSnapshot()
    .scenarios.find((s) => s.id === "ajtb-interview")!;
  const modified = structuredClone(original);
  modified.steps[0].prompt = "Спросить про сроки";
  deps.save(
    JSON.stringify({
      scenarios: [
        modified,
        { ...recipe(hook("other")), id: "custom-ajtb-interview" },
      ],
      activeIds: [original.id],
      dictionary: defaultDictionary,
    }),
  );
  const migrated = createFlow(deps);
  const state = migrated.getSnapshot();
  assert.deepEqual(
    state.scenarios.find((s) => s.id === original.id),
    original,
  );
  const [id] = state.activeIds;
  assert.notEqual(id, original.id);
  const custom = state.scenarios.find((s) => s.id === id)!;
  assert.deepEqual(custom.steps, modified.steps);
  assert.notEqual(custom.name, original.name);
  assert.equal(state.scenarios.length, 4);
  migrated.setActive([id]);
  assert.deepEqual(createFlow(deps).getSnapshot().scenarios, state.scenarios);
});

test("Копия подсказок передаёт следующему шагу определение из словаря или ответ помощника", async () => {
  const { flow, deps, calls, setup } = fixture(async (url) =>
    url.endsWith("/assistant")
      ? JSON.stringify({ choices: [{ message: { content: "Ответ модели" } }] })
      : "Принято",
  );
  const source = flow.getSnapshot().scenarios.find((s) => s.id === "terms")!;
  const copy = cloneScenario(source, "Моя подсказка", "short");
  const [example] = copy.steps;
  assert.equal(example.hintStyle, "short");
  assert.equal(isHintScenario(copy), true);
  example.prompt = "Дай пример";
  copy.steps.push(hook("next", [example.id]), hook("parallel"));
  setup(copy);
  const restored = createFlow(deps);
  await restored.receive(mic);
  assert.equal(calls.filter((c) => c.url.endsWith("/assistant")).length, 0);
  assert.match(
    String(calls.find((c) => c.url.endsWith("/next"))?.body.text),
    /Webhook/,
  );
  calls.length = 0;
  await restored.receive({ ...mic, id: 2, text: "Шардинг" });
  assert.equal(calls.length, 3);
  assert.match(
    JSON.stringify(calls.find((c) => c.url.endsWith("/assistant"))?.body),
    /Дай пример/,
  );
  assert.equal(
    calls.find((c) => c.url.endsWith("/next"))?.body.text,
    "Ответ модели",
  );
  calls.length = 0;
  await restored.receive({ ...mic, id: 3, text: "да" });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /parallel$/);
});

test("Новая копия получает отдельный идентификатор, редактирование и удаление не задевают шаблон", () => {
  const { flow, deps } = fixture();
  for (const source of flow.getSnapshot().scenarios) {
    const original = structuredClone(source);
    const draft = cloneScenario(source, "Копия", "example");
    assert.ok(isBuiltIn(source.id));
    assert.ok(!isBuiltIn(draft.id));
    assert.equal(draft.name, "Копия");
    assert.equal(flow.getSnapshot().scenarios.length, 2);
    draft.steps[0].name = "Мой шаг";
    flow.save(draft);
    assert.deepEqual(flow.getSnapshot().activeIds, ["terms"]);
    const saved = createFlow(deps);
    assert.deepEqual(
      saved.getSnapshot().scenarios.find((s) => s.id === draft.id),
      draft,
    );
    saved.remove(draft.id);
    assert.deepEqual(
      saved.getSnapshot().scenarios.find((s) => s.id === source.id),
      original,
    );
    flow.remove(draft.id);
  }
});

test("Две копии подсказок ведут независимые запросы, пропуск одной не скрывает вторую", async () => {
  const one = deferred(),
    two = deferred();
  const { flow, calls } = fixture(async (_url, body) =>
    JSON.stringify(body).includes("Первая копия") ? one.promise : two.promise,
  );
  const original = flow.getSnapshot().scenarios.find((s) => s.id === "terms")!;
  const copies = ["Первая копия", "Вторая копия"].map((name) => {
    const copy = cloneScenario(original, name, "example");
    copy.steps[0].prompt = name;
    flow.save(copy);
    return copy;
  });
  flow.setActive(copies.map((c) => c.id));
  const live = flow.receive({ ...mic, text: "Шардинг" });
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(flow.getSnapshot().pendingHints.length, 2);
  one.resolve(
    JSON.stringify({ choices: [{ message: { content: "[SKIP]" } }] }),
  );
  await tick();
  assert.equal(flow.getSnapshot().pendingHints.length, 1);
  two.resolve(JSON.stringify({ choices: [{ message: { content: "Ответ" } }] }));
  await live;
  assert.equal(flow.getSnapshot().pendingHints.length, 0);
  assert.equal(flow.getSnapshot().results[0].scenarioId, copies[1].id);
  assert.equal(flow.getSnapshot().results[0].isHint, true);
});

test("Удалённый шаблон интервью восстанавливается без самопроизвольного запуска", async () => {
  const { deps, calls } = fixture();
  deps.save(
    JSON.stringify({
      scenarios: [],
      activeIds: ["ajtb-interview"],
      dictionary: defaultDictionary,
    }),
  );
  const restored = createFlow(deps);
  assert.ok(
    restored.getSnapshot().scenarios.some((s) => s.id === "ajtb-interview"),
  );
  assert.deepEqual(restored.getSnapshot().activeIds, []);
  await restored.receive(line);
  assert.equal(calls.length, 0);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
test("fan out in parallel; join passes outputs to a final program", async () => {
  const block = deferred();
  const { flow, calls, entries, setup } = fixture(async (url) =>
    url.endsWith("/a") ? block.promise : "second",
  );
  setup(
    recipe(
      hook("a"),
      hook("b"),
      { id: "join", name: "Вместе", kind: "combine", dependsOn: ["a", "b"] },
      hook("last", ["join"]),
    ),
  );
  const done = flow.receive(line);
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.text, calls[1].body.text);
  assert.equal(calls[0].body.original, line.text);
  assert.equal(entries.find((e) => e.kind === "transcript")?.text, line.text);
  block.resolve("first");
  await done;
  assert.match(String(calls[2].body.text), /first.*second/s);
  assert.equal(flow.getSnapshot().busy, 0);
  assert.equal(flow.getSnapshot().results.length, 4);
});
test("bad branch isolated, downstream skipped, independent steps saved", async () => {
  const { flow, setup, calls } = fixture(async (url) => {
    if (url.endsWith("bad")) throw Error("offline");
    return "survived";
  });
  setup(recipe(hook("bad"), hook("skip", ["bad"]), hook("ok")));
  await flow.receive(line);
  assert.equal(calls.length, 2);
  const status = (id: string) =>
    flow.getSnapshot().results.find((r: FlowResult) => r.stepId === id)?.status;
  assert.equal(status("bad"), "error");
  assert.equal(status("skip"), "skipped");
  assert.equal(status("ok"), "ok");
});
test("switch, multiple scenarios, source filter, dedup, archive replay and history", async () => {
  const { flow, setup, entries, calls, deps } = fixture();
  setup(recipe(hook("one")));
  flow.save({ ...recipe(hook("two")), id: "other", source: "both" });
  flow.setActive(["demo", "other", "other"]);
  await flow.receive(line);
  await flow.receive(line);
  await flow.receive({ ...line, source: "microphone", id: 2 });
  assert.equal(calls.length, 3);
  flow.setActive([]);
  await flow.receive({ ...line, id: 3 });
  assert.equal(calls.length, 3);
  await flow.replay(5, [line], ["other"]);
  assert.equal(calls.length, 4);
  assert.equal(entries.filter((e) => e.kind === "transcript").length, 3);
  const reload = createFlow(deps);
  await reload.history(5);
  await reload.history(5);
  assert.equal(reload.getSnapshot().results.length, 4);
  assert.ok(reload.getSnapshot().results.some((r: FlowResult) => r.replay));
});
test("cancel suppresses late responses and prevents further external dispatch", async () => {
  const block = deferred();
  const { flow, setup, calls } = fixture(() => block.promise);
  setup(recipe(hook("a"), hook("after", ["a"])));
  const run = flow.receive(line);
  await tick();
  flow.cancel(5);
  block.resolve("late");
  await run;
  assert.equal(calls.length, 1);
  assert.equal(flow.getSnapshot().results.length, 0);
  assert.equal(flow.getSnapshot().busy, 0);
});
test("offline glossary: idioms, literal boundaries, dedup, original retained", async () => {
  const { flow, setup, calls } = fixture();
  const words = glossary(defaultDictionary);
  assert.equal(
    words.normalize("скопление APIX и Jobs tobidan"),
    "скопление APIX и Jobs to Be Done",
  );
  setup(recipe({ id: "d", name: "Термины", kind: "glossary", dependsOn: [] }));
  await flow.receive(line);
  await flow.receive({ ...line, id: 2 });
  const cards = flow.getSnapshot().results.filter((r: FlowResult) => r.visible);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].original, line.text);
  assert.match(cards[0].normalized, /Event Sourcing/);
  assert.match(cards[0].text, /Event Sourcing/);
  assert.equal(calls.length, 0);
});
test("no cycles, missing dependencies, unsafe URLs or silent external access", () => {
  assert.throws(() => validateScenario(recipe(hook("a", ["a"]))));
  assert.throws(() => validateScenario(recipe(hook("a", ["unknown"]))));
  for (const url of [
    "file:///etc",
    "https://localhost.evil",
    "https://x.y",
    "http://127.0.0.1.example",
    "https://u:p@localhost/",
  ]) {
    assert.throws(() => validateScenario(recipe({ ...hook("a"), url })));
  }
  assert.doesNotThrow(() =>
    validateScenario(
      recipe({ ...hook("a"), url: "https://example.org", allowExternal: true }),
    ),
  );
});
test("local chat model receives system instructions and scoped context, notes are plain text", async () => {
  const { flow, setup, calls } = fixture(async () =>
    JSON.stringify({ choices: [{ message: { content: "Текст" } }] }),
  );
  setup(
    recipe({
      id: "m",
      name: "Модель",
      kind: "llm",
      dependsOn: [],
      url: "http://localhost:11434/v1/chat/completions",
      model: "qwen",
      prompt: "Коротко",
    }),
  );
  await flow.receive({ ...line, source: "microphone", text: "контекст" });
  await flow.receive({ ...line, id: 2, start_ms: 4500 });
  assert.match(JSON.stringify(calls[0].body), /контекст/);
  assert.equal(flow.getSnapshot().results[0].text, "Текст");
});

test("two local HTTP services receive the same line, a last step sees both outputs, one unavailable branch is isolated", async (t) => {
  const { createServer } = await import("node:http");
  const received: { route: string; body: Record<string, unknown> }[] = [];
  async function listener(reply: string) {
    const server = createServer(async (req, res) => {
      const parts: Buffer[] = [];
      for await (const chunk of req) parts.push(chunk);
      received.push({
        route: req.url!,
        body: JSON.parse(Buffer.concat(parts).toString()),
      });
      res.writeHead(req.url === "/fail" ? 503 : 200, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify({ result: reply }));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No port");
    return "http://127.0.0.1:" + address.port;
  }
  const a = await listener("карточка"),
    b = await listener("вопрос");
  const { flow, setup } = fixture(async (url, body) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error("HTTP " + response.status);
    return response.text();
  });
  setup(
    recipe(
      { ...hook("card"), url: a + "/card" },
      { ...hook("question"), url: b + "/question" },
      { ...hook("merge", ["card", "question"]), url: a + "/merge" },
      { ...hook("bad"), url: b + "/fail" },
    ),
  );
  await flow.receive(line);
  assert.equal(received.length, 4);
  const body = (path: string) => received.find((r) => r.route === path)!.body;
  assert.equal(body("/card").text, body("/question").text);
  assert.deepEqual(body("/merge").inputs, [
    { id: "card", name: "card", text: "карточка" },
    { id: "question", name: "question", text: "вопрос" },
  ]);
  assert.equal(
    flow.getSnapshot().results.filter((r) => r.status === "error")[0].text,
    "HTTP 503",
  );
});
test("AJTBD template stays local, opt-in and asks one question with the original transcript", async () => {
  const { flow, calls } = fixture(async () =>
    JSON.stringify({
      choices: [{ message: { content: "Когда это произошло?" } }],
    }),
  );
  const template = flow
    .getSnapshot()
    .scenarios.find((s) => s.id === "ajtb-interview");
  assert.ok(template);
  assert.ok(!flow.getSnapshot().activeIds.includes(template.id));
  flow.setActive([template.id]);
  await flow.receive(line);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).hostname, "127.0.0.1");
  assert.match(JSON.stringify(calls[0].body), /ивент сорсинг/);
});
test("timeout isolates non-responsive provider, config restore keeps the custom dictionary", async () => {
  const { flow, deps, setup } = fixture(() => new Promise(() => {}));
  flow.setDictionary("волна = Wave | пример");
  setup(recipe({ ...hook("a"), timeoutMs: 1000 }));
  const restored = createFlow(deps);
  assert.equal(restored.getSnapshot().dictionary, "волна = Wave | пример");
  await restored.receive(line);
  assert.equal(restored.getSnapshot().busy, 0);
  assert.equal(restored.getSnapshot().results[0].status, "error");
});
test("switch and edit abort queued old deliveries; active archive replay remains explicit", async () => {
  const block = deferred();
  const { flow, setup, calls } = fixture(() => block.promise);
  setup(recipe(hook("a"), hook("b", ["a"])));
  const first = flow.receive(line);
  const queued = flow.receive({ ...line, id: 2 });
  await tick();
  flow.setActive([]);
  block.resolve("late result");
  await Promise.all([first, queued]);
  assert.equal(calls.length, 1);
});
test("forgetting a meeting prevents late output from resurfacing", async () => {
  const block = deferred();
  const { flow, setup } = fixture(() => block.promise);
  setup(recipe(hook("a")));
  const promise = flow.receive(line);
  await tick();
  flow.forget(5);
  block.resolve("late");
  await promise;
  await flow.history(5);
  assert.equal(flow.getSnapshot().results.length, 0);
});

test("an external system-only step never sees microphone context or a transcript recorded before consent", async () => {
  const { flow, calls, setup } = fixture(async () =>
    JSON.stringify({ choices: [{ message: { content: "ok" } }] }),
  );
  flow.setActive([]);
  await flow.receive({ ...line, id: 21, text: "до включения" });
  const external: Step = {
    ...hook("ai"),
    kind: "llm",
    model: "test",
    url: "https://example.org/v1",
    allowExternal: true,
  };
  setup({ ...recipe(external), contextSeconds: 90 });
  await flow.receive({
    ...line,
    source: "microphone",
    id: 22,
    text: "мой голос",
  });
  await flow.receive({ ...line, id: 23, text: "публичная" });
  await flow.receive({ ...line, id: 24, text: "контроль" });
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(calls), /мой голос|до включения/);
  assert.match(JSON.stringify(calls[1].body), /публичная/);
});
test("deleting an external scenario cancels an active replay", async () => {
  const block = deferred();
  const { flow, setup, calls } = fixture(() => block.promise);
  setup(recipe(hook("a"), hook("b", ["a"])));
  const replay = flow.replay(5, [line, { ...line, id: 2 }]);
  await tick();
  flow.remove("demo");
  block.resolve("late");
  await replay;
  assert.equal(calls.length, 1);
});
test("editing a step changes only future requests and does not leak URLs to error logs", async () => {
  const { flow, entries, setup } = fixture(async () => {
    throw Error("Failed POST http://127.0.0.1:3000/secret/document?token=123");
  });
  setup(recipe(hook("a")));
  await flow.receive(line);
  assert.doesNotMatch(JSON.stringify(entries), /secret|token=123/);
});

test("a journal write failure reports an error without blocking independent work", async () => {
  const { deps } = fixture();
  const flow = createFlow({
    ...deps,
    append: async () => {
      throw Error("full disk");
    },
  });
  flow.save(recipe(hook("hook")));
  flow.setActive(["demo"]);
  await flow.receive(line);
  assert.match(flow.getSnapshot().error ?? "", /журнал/);
  assert.equal(flow.getSnapshot().results[0].status, "ok");
});
test("known onboarding transcription errors are corrected, ambiguous words stay untouched", () => {
  const words = glossary(defaultDictionary);
  assert.equal(
    words.normalize("В приложении проходят аймбардинг."),
    "В приложении проходят Onboarding.",
  );
  assert.equal(words.normalize("Дели, май и апрель"), "Дели, май и апрель");
});

test("single built-in hint mode is active by default and keeps glossary and local inference short", async () => {
  const { flow, deps, calls } = fixture(async (_url, _body, external) => {
    assert.equal(external, false);
    return JSON.stringify({
      choices: [
        {
          message: {
            content: "Шардирование делит данные. Например, по регионам.",
          },
        },
      ],
    });
  });
  const state = flow.getSnapshot();
  assert.deepEqual(state.activeIds, ["terms"]);
  assert.deepEqual(state.scenarios.map((s) => s.id).sort(), [
    "ajtb-interview",
    "terms",
  ]);
  assert.equal(
    state.scenarios.find((s) => s.id === "terms")?.name,
    "Подсказки",
  );
  assert.equal(state.hintStyle, "short");
  flow.setActive(["terms"]);
  await flow.receive(line);
  await flow.receive({ ...line, id: 2 });
  assert.equal(calls.length, 0);
  assert.equal(flow.getSnapshot().results.length, 1);
  assert.doesNotMatch(flow.getSnapshot().results[0].text, /Например/);
  const restored = createFlow(deps);
  assert.equal(restored.getSnapshot().hintStyle, "short");
  await restored.receive({ ...line, id: 3, text: "Вебхук" });
  assert.doesNotMatch(restored.getSnapshot().results[0].text, /Например/);
  assert.equal(calls.length, 0);
  await restored.receive({ ...line, id: 4, text: "А что такое шардирование?" });
  assert.equal(calls[0].url, "http://127.0.0.1:12468/handymeet/assistant");
  assert.equal(calls[0].body.meetingId, line.meeting_id);
  assert.equal(calls[0].body.replay, false);
  await restored.replay(5, [{ ...line, id: 8, text: "Канбан" }]);
  assert.equal(calls[1].body.replay, true);
  assert.match(JSON.stringify(calls[0].body), /без пример/i);
  assert.equal(
    restored.getSnapshot().results[1].text,
    "Шардирование делит данные.",
  );
  await restored.receive({
    ...line,
    id: 5,
    text: "Где применяют шардирование?",
  });
  assert.match(JSON.stringify(calls[2].body), /без пример/i);
  assert.doesNotMatch(restored.getSnapshot().results[3].text, /Например/);
});
test("the dictionary bypasses a slow unknown-term request", async () => {
  const waiting = deferred();
  const { flow, calls } = fixture(() => waiting.promise);
  flow.setActive(["terms"]);
  const first = flow.receive({ ...line, text: "Сегментация" });
  await tick();
  const next = flow.receive({ ...line, id: 2 });
  await tick();
  const found = flow.getSnapshot().results[0]?.text;
  waiting.resolve(
    JSON.stringify({ choices: [{ message: { content: "[SKIP]" } }] }),
  );
  await Promise.all([first, next]);
  assert.match(found ?? "", /Event Sourcing/);
  assert.equal(calls.length, 1);
});
test("migrate original presets once, keeping the custom dictionary, active selection and user changes", () => {
  const { deps } = fixture();
  const custom = recipe(hook("handler"));
  const oldTerms = {
    id: "terms",
    name: "Подсказки по терминам",
    source: "system",
    steps: [{ id: "terms", name: "Словарь", kind: "glossary", dependsOn: [] }],
  };
  const chat = {
    kind: "llm",
    dependsOn: [],
    url: "http://127.0.0.1:12468/v1/chat/completions",
    model: "gemma3:4b",
    timeoutMs: 90000,
  };
  const oldCoach = {
    id: "coach",
    name: "Объяснения с примером · Ollama",
    source: "system",
    contextSeconds: 45,
    steps: [
      {
        ...chat,
        id: "explain",
        name: "Объяснение",
        prompt:
          "Выдели новый специальный термин из последней реплики. Если в ней нет нового термина, ответь только [SKIP]. Иначе объясни его по-русски в одном-двух коротких абзацах с простым практическим примером. Не повторяй термины из контекста.",
      },
    ],
  };
  const oldActions = {
    id: "actions",
    name: "Договорённости · Ollama",
    source: "both",
    contextSeconds: 90,
    steps: [
      {
        ...chat,
        id: "actions",
        name: "Следующий шаг",
        prompt:
          "Выдели из последней реплики только явно сформулированные договорённости. Кто, что сделает и к какому сроку, если это названо? Для остальных реплик ответь только [SKIP].",
      },
    ],
  };
  const dictionary = "доставка = Delivery | Услуга курьера";
  const activeIds = ["coach", "terms", "actions", "demo"];
  deps.save(
    JSON.stringify({
      scenarios: [oldTerms, oldCoach, oldActions, custom],
      dictionary,
      activeIds,
    }),
  );
  const flow = createFlow(deps);
  assert.deepEqual(flow.getSnapshot().activeIds, ["terms", "demo"]);
  assert.deepEqual(
    flow
      .getSnapshot()
      .scenarios.map((s) => s.id)
      .sort(),
    ["ajtb-interview", "demo", "terms"],
  );
  assert.equal(flow.getSnapshot().dictionary, dictionary);
  assert.throws(() => flow.remove("terms"));
  assert.throws(() => flow.save({ ...custom, id: "terms" }));
  const edited = [
    { ...oldTerms, name: "Свой словарь" },
    { ...oldCoach, steps: [{ ...oldCoach.steps[0], prompt: "По-своему" }] },
    { ...oldActions, name: "Свои договорённости" },
    custom,
  ];
  deps.save(JSON.stringify({ scenarios: edited, dictionary, activeIds }));
  const upgraded = createFlow(deps);
  const snapshot = upgraded.getSnapshot();
  assert.equal(snapshot.activeIds.length, 4);
  assert.ok(
    snapshot.activeIds.some(
      (id) =>
        snapshot.scenarios.find((s) => s.id === id)?.name === "Свой словарь",
    ),
  );
  assert.ok(snapshot.scenarios.some((s) => s.steps[0].prompt === "По-своему"));
  assert.ok(snapshot.scenarios.some((s) => s.name === "Свои договорённости"));
  upgraded.markKnown("Пример");
  assert.deepEqual(
    createFlow(deps).getSnapshot().scenarios,
    snapshot.scenarios,
  );
});

test("only an unmodified interview upgrades to the assistant route and context excludes private lines", async () => {
  const { deps, calls, flow } = fixture(async () =>
    JSON.stringify({ choices: [{ message: { content: "[SKIP]" } }] }),
  );
  const interview = flow
    .getSnapshot()
    .scenarios.find((s) => s.id === "ajtb-interview")!;
  const localUrl = "http://127.0.0.1:12468/v1/chat/completions";
  const old = {
    ...interview,
    name: "AJTBD · следующий вопрос · Ollama",
    steps: interview.steps.map((step) => ({ ...step, url: localUrl })),
  };
  const config = {
    scenarios: [old],
    activeIds: [old.id],
    dictionary: defaultDictionary,
  };
  deps.save(JSON.stringify(config));
  const upgraded = createFlow(deps);
  await upgraded.receive({
    ...line,
    text: "Не передавать микрофон",
    source: "microphone",
  });
  await upgraded.receive({ ...line, id: 2 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:12468/handymeet/assistant");
  assert.equal(calls[0].body.meetingId, line.meeting_id);
  assert.equal(calls[0].body.replay, false);
  assert.doesNotMatch(JSON.stringify(calls), /Не передавать микрофон/);
  old.steps[0].prompt = "Свой промпт";
  deps.save(JSON.stringify(config));
  const customized = createFlow(deps);
  await customized.receive(line);
  assert.equal(calls[1].url, localUrl);
  assert.match(JSON.stringify(calls[1].body), /Свой промпт/);
  assert.equal(calls[1].body.meetingId, undefined);
});

const mic: Line = {
  ...line,
  source: "microphone",
  speaker_id: "me",
  speaker_name: "Я",
  text: "Вебхук",
};
test("self-test: microphone terms appear once in the live panel and in a local replay", async () => {
  const { flow, calls } = fixture();
  flow.setActive(["terms"]);
  await flow.receive(mic);
  const result = flow.getSnapshot().results[0];
  assert.ok(result?.visible, "microphone must reach the hint card");
  assert.equal(result.speaker, "Я");
  assert.match(result.text, /Webhook/);
  await flow.receive({ ...line, id: 2, text: "вебхук" });
  assert.equal(flow.getSnapshot().results.length, 1);
  await flow.receive({ ...line, id: 3 });
  assert.equal(flow.getSnapshot().results.length, 2);
  await flow.replay(5, [mic]);
  assert.equal(flow.getSnapshot().results[2]?.replay, true);
  assert.equal(calls.length, 0);
});
test("a saved system-only built-in preset upgrades without a duplicate or losing its style", async () => {
  const { deps, calls } = fixture(async () =>
    JSON.stringify({
      choices: [{ message: { content: "Шардинг — разделение данных." } }],
    }),
  );
  deps.save(
    JSON.stringify({
      scenarios: [
        {
          id: "terms",
          name: "Подсказки",
          source: "system",
          contextSeconds: 45,
          steps: [
            { id: "terms", name: "Подсказка", kind: "glossary", dependsOn: [] },
          ],
        },
      ],
      activeIds: ["terms"],
      hintStyle: "short",
      dictionary: defaultDictionary,
    }),
  );
  const saved = createFlow(deps);
  await saved.receive({ ...mic, text: "Шардинг" });
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(calls[0].body), /Шардинг/);
  assert.equal(saved.getSnapshot().hintStyle, "short");
  assert.deepEqual(
    saved.getSnapshot().scenarios.map((s) => s.id),
    ["terms", "ajtb-interview"],
  );
  assert.equal(saved.getSnapshot().results[0]?.visible, true);
});
test("После обновления Подсказки слышат микрофон при старом фильтре только для собеседников, а другие сценарии сохраняют свои фильтры", async () => {
  const { flow, deps, calls } = fixture();
  flow.save(recipe(hook("handler")));
  flow.setActive(["terms", "ajtb-interview", "demo"]);
  deps.save(
    JSON.stringify({ ...JSON.parse(deps.load()), hintSource: "system" }),
  );
  const restored = createFlow(deps);
  await restored.receive(mic);
  assert.match(restored.getSnapshot().results[0]?.text ?? "", /Webhook/);
  assert.equal(calls.length, 0);
  await restored.receive({ ...line, id: 2 });
  assert.equal(calls.length, 2);
  assert.doesNotMatch(JSON.stringify(calls), /Вебхук/);
  assert.ok(
    restored
      .getSnapshot()
      .results.some((r) => r.text.startsWith("Event Sourcing")),
  );
  restored.markKnown("Склад");
  assert.equal("hintSource" in JSON.parse(deps.load()), false);
});

test("Смена помощника отбрасывает старую очередь и контекст только в выбранной встрече, без потери расшифровки", async (t) => {
  const first = deferred();
  const ok = JSON.stringify({ choices: [{ message: { content: "Готово" } }] });
  const { flow, calls, entries } = fixture(async (_url, body) =>
    JSON.stringify(body).includes("локально один") ? first.promise : ok,
  );
  t.after(() => first.resolve(ok));
  flow.setActive(["terms"]);
  const previous = flow.receive({ ...mic, text: "локально один" });
  const waiting = flow.receive({ ...mic, id: 2, text: "локально два" });
  await flow.receive({ ...line, meeting_id: 6, text: "другая встреча" });
  await tick();
  const change = deferred();
  const switched = flow.switchAssistant(
    5,
    async () => (await change.promise) === "ok",
  );
  const during = flow.receive({ ...mic, id: 3, text: "во время смены" });
  await tick();
  assert.equal(calls.length, 2);
  change.resolve("ok");
  assert.equal(await switched, true);
  await Promise.all([previous, waiting, during]);
  await flow.receive({ ...mic, id: 4, text: "новый вопрос" });
  await flow.receive({
    ...line,
    meeting_id: 6,
    id: 2,
    text: "ещё один вопрос",
  });
  assert.match(JSON.stringify(calls.slice(2)), /во время смены/);
  assert.doesNotMatch(JSON.stringify(calls.slice(2)), /локально/);
  assert.match(JSON.stringify(calls[calls.length - 1].body), /другая встреча/);
  assert.equal(entries.filter((e) => e.kind === "transcript").length, 6);
  assert.deepEqual(flow.getSnapshot().pendingHints, []);
});

test("После сбоя переключения помощника новые реплики снова обрабатываются", async () => {
  const { flow, calls } = fixture();
  flow.setActive(["terms"]);
  await assert.rejects(
    flow.switchAssistant(5, async () => {
      throw Error("Сбой");
    }),
    /Сбой/,
  );
  await flow.receive({ ...mic, text: "проверка" });
  assert.equal(calls.length, 1);
});

test("Когда с микрофона спрашивают про метод Солид и расшифровку каждой буквы, нужна одна полная подсказка без ожидания модели", async () => {
  const { flow, calls } = fixture();
  flow.setActive(["terms"]);
  await flow.receive({ ...mic, text: "Объясни метод Солид?" });
  await flow.receive({
    ...mic,
    id: 2,
    start_ms: 3100,
    end_ms: 4400,
    text: "Как расшифровывается каждая буква?",
  });
  const { results } = flow.getSnapshot();
  assert.equal(calls.length, 0, "SOLID нужно объяснять без запроса к модели");
  assert.equal(results.length, 1);
  assert.ok(results[0].visible);
  assert.match(results[0].text, /^SOLID\n/);
  for (const name of [
    "Single Responsibility",
    "Open/Closed",
    "Liskov Substitution",
    "Interface Segregation",
    "Dependency Inversion",
  ]) {
    assert.ok(results[0].text.includes(name), name);
  }
  await flow.receive({ ...mic, id: 3, text: "А как расшифровывается HTTP?" });
  assert.equal(calls.length, 1);
});

test("Повторная прямая просьба расшифровать SOLID возвращает исчезнувшую подсказку, простое упоминание не дублирует её", async () => {
  const { flow, calls } = fixture();
  flow.setActive(["terms"]);
  await flow.receive({ ...mic, id: 11, text: "Начнём с SOLID" });
  await flow.receive({
    ...mic,
    id: 12,
    start_ms: 70000,
    end_ms: 71000,
    text: "Вернёмся к SOLID",
  });
  assert.equal(flow.getSnapshot().results.length, 1);
  await flow.receive({
    ...mic,
    id: 13,
    start_ms: 80000,
    end_ms: 82000,
    text: "Как расшифровывается метод Солид?",
  });
  assert.equal(flow.getSnapshot().results.length, 2);
  assert.equal(calls.length, 0);
});

test("SOLID распознаётся на обоих языках, с точками и без них, без совпадений внутри слов", () => {
  const words = glossary(defaultDictionary);
  for (const term of [
    "Солид",
    "SOLID",
    "Solid",
    "S.O.L.I.D.",
    "С. О. Л. И. Д.",
  ]) {
    const text = words.explain(
      "Как расшифровывается метод " + term + "?",
      new Set(),
      true,
    );
    assert.match(text, /^SOLID\n.*Dependency Inversion/s);
    assert.doesNotMatch(text, /Например/);
  }
  assert.equal(
    words.lookup("Солидный, солидарность, SolidWorks").hasDefinition,
    false,
  );
});

test("Обновление словаря добавляет SOLID один раз и сохраняет пользовательские правки", async () => {
  const { deps, calls } = fixture();
  const old = defaultDictionary
    .split("\n")
    .filter((row) => !row.includes("= SOLID |"))
    .join("\n");
  const custom = old + "\nкастом = Custom | Свой термин";
  const config = { scenarios: [], dictionary: custom, activeIds: ["terms"] };
  deps.save(JSON.stringify(config));
  const restored = createFlow(deps);
  await restored.receive({ ...line, text: "Что такое Solid?" });
  assert.match(restored.getSnapshot().results[0].text, /Single Responsibility/);
  assert.ok(restored.getSnapshot().dictionary.includes(custom));
  assert.equal(calls.length, 0);
  restored.setDictionary(custom);
  assert.equal(createFlow(deps).getSnapshot().dictionary, custom);
  const own = custom + "\nсолид = SOLID | Моё определение";
  deps.save(JSON.stringify({ ...config, dictionary: own }));
  assert.equal(createFlow(deps).getSnapshot().dictionary, own);
});

test("После миграции любого из двух форматов помощник получает вопрос о расшифровке, ближайший контекст и указание раскрывать буквы", async () => {
  for (const style of ["short", "example"] as const) {
    const {
      flow: original,
      calls,
      deps,
    } = fixture(async () =>
      JSON.stringify({ choices: [{ message: { content: "[SKIP]" } }] }),
    );
    original.setActive(["terms"]);
    deps.save(JSON.stringify({ ...JSON.parse(deps.load()), hintStyle: style }));
    const flow = createFlow(deps);
    assert.equal(flow.getSnapshot().hintStyle, "short");
    flow.setActive(["terms"]);
    await flow.receive({ ...line, text: "Что такое HTTP?" });
    await flow.receive({
      ...mic,
      id: 2,
      start_ms: 3100,
      end_ms: 4400,
      text: "Как расшифровывается каждая буква?",
    });
    assert.equal(calls.length, 2);
    const messages = calls[1].body.messages as { content: string }[];
    assert.match(messages[0].content, /аббревиатур.*букв/iu);
    assert.match(messages[0].content, /уточн.*контекст/iu);
    assert.match(JSON.parse(messages[1].content).context, /HTTP/);
  }
});
