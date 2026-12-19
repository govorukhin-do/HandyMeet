// Run with NODE_PATH pointing to jsdom, as for panel-smoke.cjs. No Tauri or external calls.
const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const { build } = require("esbuild");
const ru = require("../../i18n/locales/ru/translation.json").meet;

test("Сценарии открываются списком, редактор соединяет программы параллельно и последовательно и объединяет ответы", async () => {
  const { window } = new JSDOM('<div id="root"></div>', {
    url: "http://localhost",
  });
  Object.assign(globalThis, {
    window,
    document: window.document,
    localStorage: window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const bundle = await build({
    stdin: {
      contents: `
      export {ScenarioEditor} from "./ScenarioEditor"
      export {act, createElement} from "react"
      export {createRoot} from "react-dom/client"
      export {flow} from "../../flows"
    `,
      resolveDir: __dirname,
    },
    absWorkingDir: require("node:path").resolve(__dirname, "../../.."),
    bundle: true,
    external: ["react", "react-dom"],
    jsx: "automatic",
    format: "cjs",
    platform: "node",
    write: false,
    loader: { ".css": "empty" },
    plugins: [
      {
        name: "offline",
        setup(b) {
          b.onResolve(
            { filter: /^(react-i18next|@tauri-apps\/api\/core|@\/bindings)$/ },
            (args) => ({ path: args.path, namespace: "offline" }),
          );
          b.onLoad({ filter: /.*/, namespace: "offline" }, () => ({
            contents: `
        const meet=${JSON.stringify(ru)};
        export const useTranslation=()=>({t:(key)=>meet[key],i18n:{language:"ru"}});
        export const events={};
        export const invoke=async (command)=>{ if(command==="meeting_get_summary_focus")return "";if(command==="meeting_set_summary_focus")return;throw Error("No native calls in this test") };
      `,
          }));
        },
      },
    ],
  });
  const mod = { exports: {} };
  new Function("module", "exports", "require", bundle.outputFiles[0].text)(
    mod,
    mod.exports,
    require,
  );
  const { act, createElement, createRoot, ScenarioEditor, flow } = mod.exports;
  const root = createRoot(document.getElementById("root"));
  let historyCalls = 0;
  const click = async (label) => {
    const b = Array.from(document.querySelectorAll("button")).find(
      (b) =>
        b.textContent.trim() === label ||
        b.getAttribute("aria-label") === label,
    );
    assert.ok(b, label);
    await act(async () => b.click());
  };
  try {
    await act(async () =>
      root.render(
        createElement(ScenarioEditor, { openHistory: () => historyCalls++ }),
      ),
    );
    function expectList() {
      assert.equal(
        document.querySelectorAll("input, textarea, select").length,
        0,
        "Поля редактора и словаря не должны выводиться на первом экране",
      );
      assert.match(
        document.body.textContent,
        /Во время встречи.*После встречи/,
      );
    }
    expectList();
    const originals = JSON.stringify(flow.getSnapshot().scenarios);
    for (const label of ["Интервью AJTBD", "Подсказки"]) {
      await click(label);
      assert.ok(
        !document.querySelector(".hm-fields, footer, .hm-step-actions"),
        "Шаблон открывается только для просмотра",
      );
      await click("Создать копию");
      const name = document.querySelector(".hm-fields input").value;
      assert.ok(name.startsWith(label) && name !== label);
      assert.ok(document.querySelector(".hm-step-map"));
      assert.ok(!document.querySelector(".hm-step-actions, .hm-step-form"));
      await click("Настроить шаг 1");
      assert.ok(document.querySelector(".hm-step-form textarea").value);
      assert.ok(!document.querySelector(".hm-step-actions"));
      await click("К схеме");
      await click(ru.save);
      await click("Назад");
      assert.ok(flow.getSnapshot().scenarios.some((s) => s.name === name));
      assert.equal(
        JSON.stringify(flow.getSnapshot().scenarios.slice(0, 2)),
        originals,
      );
    }
    await click("Подсказки");
    assert.doesNotMatch(
      document.body.textContent,
      /Только собеседники|С примером|Формат подсказок/,
    );
    const openExamples = async () => {
      const toggle = document.querySelector(".hm-examples summary");
      assert.equal(toggle?.textContent.trim(), "Примеры по запросу");
      await act(async () => toggle.click());
    };
    await openExamples();
    const context = () => document.querySelector(".hm-examples textarea");
    const route = () => document.querySelector(".hm-examples select");
    assert.equal(context().maxLength, 1500);
    assert.equal(route().value, "");
    const copies = flow.getSnapshot().scenarios.slice(2);
    assert.deepEqual(
      Array.from(route().options, (o) => o.value),
      ["", ...copies.map((s) => s.id)],
    );
    const project = "Разрабатываем приложение для учёта заказов";
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(context(), project);
      context().dispatchEvent(new window.Event("input", { bubbles: true }));
      route().value = copies[0].id;
      route().dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    assert.ok(!flow.getSnapshot().exampleContext);
    window.confirm = () => false;
    await click("Назад");
    assert.equal(context().value, project);
    await click(ru.save);
    assert.equal(flow.getSnapshot().exampleContext, project);
    assert.equal(flow.getSnapshot().exampleScenarioId, copies[0].id);
    await click("Назад");
    await click("Подсказки");
    await openExamples();
    assert.equal(context().value, project);
    assert.equal(route().value, copies[0].id);
    await act(async () => flow.remove(copies[0].id));
    assert.equal(route().value, copies[0].id);
    assert.match(document.body.textContent, /Сценарий удалён/);
    assert.ok(route().selectedOptions[0].disabled);
    await click("Сбросить");
    assert.equal(context().value, "");
    assert.equal(route().value, "");
    assert.equal(flow.getSnapshot().exampleContext, project);
    await click(ru.save);
    assert.ok(!flow.getSnapshot().exampleContext);
    assert.ok(!flow.getSnapshot().exampleScenarioId);
    await click("Словарь");
    assert.ok(document.querySelector("textarea"));
    await click("Назад");
    await click("Назад");
    expectList();
    await click("Итоги и задачи");
    await click("Открыть историю");
    assert.equal(historyCalls, 1);
    if (!document.querySelector(".hm-scenario-list")) await click("Назад");
    await click("Новый сценарий");
    assert.ok(document.querySelector(".hm-fields"));
    await click("Назад");
    expectList();
    await click("Новый сценарий");
    const name = document.querySelector(".hm-fields input");
    const setValue = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    ).set;
    await act(async () => {
      setValue.call(name, "Помощник продаж");
      name.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    window.confirm = () => false;
    await click("Назад");
    assert.equal(
      document.querySelector(".hm-fields input").value,
      "Помощник продаж",
    );
    await click(ru.save);
    if (!document.querySelector(".hm-scenario-list")) await click("Назад");
    expectList();
    await click("Помощник продаж");
    assert.equal(
      document.querySelector(".hm-fields input").value,
      "Помощник продаж",
    );

    const editor = { current: null };
    let meetings = 0;
    await act(async () =>
      root.render(
        createElement(ScenarioEditor, {
          ref: editor,
          openMeeting: () => meetings++,
        }),
      ),
    );
    assert.ok(!document.querySelector(".hm-step-actions"));
    await click("Добавить шаг");
    await click("Параллельная ветка");
    const fold = document.querySelector("details:has(.hm-step-map)");
    assert.ok(fold && !fold.open);
    await act(async () => fold.querySelector("summary").click());
    assert.ok(fold.open);
    assert.equal(document.querySelectorAll(".hm-node").length, 2);
    assert.equal(document.querySelectorAll(".hm-step-heading").length, 1);
    assert.equal(
      document.querySelectorAll(".hm-node[data-input='line']").length,
      2,
    );
    await click("К схеме");
    assert.equal(document.querySelectorAll(".hm-step-heading").length, 0);
    assert.equal(document.querySelectorAll(".hm-step-edge path").length, 2);
    await click("Добавить шаг");
    await click("Следующий шаг");
    assert.equal(
      document.querySelector(".hm-node[aria-pressed='true']").dataset.input,
      "2",
    );
    await click("К схеме");
    await click("Добавить шаг");
    await click("Объединить результаты");
    assert.equal(
      document.querySelector(".hm-node[aria-pressed='true']").dataset.input,
      "1,3",
    );
    await click(ru.save);
    const stored = flow
      .getSnapshot()
      .scenarios.find((s) => s.name === "Помощник продаж");
    assert.deepEqual(stored.steps[3].dependsOn, [
      stored.steps[0].id,
      stored.steps[2].id,
    ]);
    assert.equal(stored.steps[3].kind, "combine");
    await act(async () => {
      assert.ok(editor.current.open("terms"));
    });
    await click("Словарь");
    await click("Назад");
    assert.equal(meetings, 0);
    await click("Назад");
    assert.equal(meetings, 1);
    await act(async () => {
      assert.ok(editor.current.open(""));
    });
    assert.match(document.body.textContent, /Итоги и задачи/);
    const focus = document.querySelector("[data-summary-focus]");
    assert.ok(focus);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(focus, "Выделить решения");
      focus.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    await click("Назад");
    assert.equal(meetings, 1);
    assert.equal(
      document.querySelector("[data-summary-focus]").value,
      "Выделить решения",
    );
    await act(async () =>
      document.querySelector("[data-save-summary]").click(),
    );
    await click("Назад");
    assert.equal(meetings, 2);
    await act(async () => {
      assert.ok(editor.current.open(stored.id));
    });
    await act(async () => document.querySelector(".hm-node").click());
    assert.equal(document.querySelectorAll(".hm-step-heading").length, 1);
    await click("К схеме");
    await click("Добавить шаг");
    await click("Параллельная ветка");
    await act(async () => {
      assert.equal(editor.current.open("terms"), false);
    });
    assert.equal(document.querySelectorAll(".hm-node").length, 5);
    await act(async () => {
      assert.equal(editor.current.open(stored.id), true);
    });
    assert.equal(document.querySelectorAll(".hm-node").length, 5);
  } finally {
    await act(async () => root.unmount());
    window.close();
  }
});
