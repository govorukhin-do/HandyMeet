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
  let selected = null,
    nextFolder = null,
    lastError = "",
    hold;
  window.project = async (action) => {
    if (lastError) throw Error(lastError);
    if (hold) await hold;
    if (action === "choose" && nextFolder)
      selected = { ...nextFolder, enabled: true };
    else if (action === "disable" || action === "enable")
      selected = { ...selected, enabled: action === "enable" };
    else if (action === "clear") selected = null;
    return selected?.enabled === false
      ? { ...selected, skills: 0, rules: false }
      : selected;
  };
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
        export const invoke=async (command,args)=>{ if(command==="example_project")return window.project(args.action);throw Error("No native calls in this test") };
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
    await act(async () => root.render(createElement(ScenarioEditor)));
    function expectList() {
      assert.equal(
        document.querySelectorAll("input, textarea, select").length,
        0,
        "Поля редактора и словаря не должны выводиться на первом экране",
      );
      assert.match(document.body.textContent, /Во время встречи/);
      assert.doesNotMatch(
        document.body.textContent,
        /После встречи|Итоги и задачи/,
      );
    }
    async function changeSummary(value) {
      const toggle = document.querySelector(".hm-scenario-summary summary");
      assert.equal(toggle.textContent.trim(), "Дополнить итоги");
      const field = document.querySelector(".hm-scenario-summary textarea");
      assert.equal(field.maxLength, 400);
      if (!toggle.parentElement.open) await act(async () => toggle.click());
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          "value",
        ).set.call(field, value);
        field.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
    }
    expectList();
    const originals = JSON.stringify(flow.getSnapshot().scenarios);
    for (const label of ["Интервью AJTBD", "Подсказки"]) {
      await click(label);
      assert.ok(
        !document.querySelector(".hm-fields, footer, .hm-step-actions"),
        "Шаблон открывается только для просмотра",
      );
      assert.equal(document.querySelector(".hm-scenario-summary"), null);
      await click("Создать копию");
      assert.equal(document.querySelector(".hm-scenario-summary").open, false);
      assert.equal(
        document.querySelector(".hm-scenario-summary textarea").value,
        "",
      );
      const topic =
        label === "Подсказки"
          ? "Собрать новые термины"
          : "Выписать причины выбора";
      await changeSummary(topic);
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
      assert.equal(
        flow.getSnapshot().scenarios.find((s) => s.name === name).summaryFocus,
        topic,
      );
      await click(name);
      assert.equal(
        document.querySelector(".hm-scenario-summary textarea").value,
        topic,
      );
      await click("Назад");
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
    const section = () => document.querySelector(".hm-examples");
    assert.match(section().textContent, /Без проекта.*Из проекта/);
    assert.match(section().textContent, /правил.*навык.*Codex.*Gemma/i);
    assert.equal(section().querySelector("select,textarea,details"), null);
    assert.equal(section().querySelector("[role=status]"), null);
    const path = "C:\\Projects\\Demo";
    nextFolder = { path, rules: true, skills: 3 };
    const active = () =>
      section().querySelector('[aria-pressed="true"]')?.textContent;
    assert.equal(active(), "Без проекта");
    await click("Из проекта");
    assert.equal(active(), "Из проекта");
    await click("Без проекта");
    assert.equal(active(), "Без проекта");
    assert.equal(selected.path, path);
    await click("Из проекта");
    assert.equal(active(), "Из проекта");
    assert.equal(section().querySelector("[title]").title, path);
    assert.match(section().textContent, /Demo.*правил.*3/i);
    assert.ok(!section().textContent.includes(path));
    nextFolder = null;
    await click("Сменить");
    assert.match(section().textContent, /Demo/);
    lastError = "Нет правил и навыков";
    await click("Сменить");
    assert.match(section().textContent, /Demo.*Нет правил и навыков/);
    lastError = "";
    nextFolder = { path: "D:/Other", rules: false, skills: 1 };
    let release;
    hold = new Promise((resolve) => (release = resolve));
    await click("Сменить");
    assert.equal(section().querySelector("[role=status]"), null);
    await act(async () => new Promise((r) => setTimeout(r, 330)));
    assert.ok(section().querySelector("[role=status]"));
    assert.match(section().textContent, /Demo/);
    await act(async () => release());
    hold = null;
    assert.match(section().textContent, /Other/);
    assert.ok(section().querySelector("[role=status]"));
    await click("Сменить");
    assert.ok(section().querySelector("[role=status]"));
    await act(async () => new Promise((r) => setTimeout(r, 320)));
    assert.equal(section().querySelector("[role=status]"), null);
    await click("Назад");
    await click("Подсказки");
    assert.match(section().textContent, /Other/);
    await click("Назад");
    lastError = "Папка недоступна";
    await click("Подсказки");
    assert.match(section().textContent, /Папка недоступна/);
    lastError = "";
    await click("Отвязать");
    assert.equal(selected, null);
    assert.match(section().textContent, /Без проекта/);
    await click("Словарь");
    assert.ok(document.querySelector("textarea"));
    await click("Назад");
    await click("Назад");
    expectList();
    const copies = flow.getSnapshot().scenarios.slice(2);
    assert.equal(copies[0].summaryFocus, "Выписать причины выбора");
    assert.equal(copies[1].summaryFocus, "Собрать новые термины");
    await click(copies[0].name);
    await changeSummary("");
    await click(ru.save);
    await click("Назад");
    assert.ok(!flow.getSnapshot().scenarios[2].summaryFocus);
    assert.equal(
      flow.getSnapshot().scenarios[3].summaryFocus,
      "Собрать новые термины",
    );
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
      assert.equal(editor.current.open(""), false);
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
