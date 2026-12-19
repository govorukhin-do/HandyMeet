import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { transformSync } from "esbuild";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const require = createRequire(import.meta.url);
const { code } = transformSync(
  readFileSync(new URL("ModePicker.tsx", import.meta.url), "utf8"),
  { loader: "tsx", jsx: "automatic", format: "cjs" },
);

// Keep the real JSX and callbacks. Stub the app stores and native bridge.
function fixture() {
  const state = {
    scenarios: [
      { id: "terms", name: "Подсказки" },
      { id: "ajtb-interview", name: "Интервью AJTBD" },
      { id: "custom", name: "Мой сценарий" },
    ],
    activeIds: [],
  };
  const configured = [];
  const mod = { exports: {} };
  new Function("module", "require", code)(mod, (id) => {
    if (id === "react-i18next")
      return { useTranslation: () => ({ i18n: { language: "ru" } }) };
    if (id === "../../flows") return { useFlows: () => state };
    if (id.endsWith(".css")) return {};
    return require(id);
  });
  const render = () =>
    mod.exports.ModePicker({
      select: (ids) => {
        state.activeIds = ids;
      },
      report: (error) => {
        throw error;
      },
      onConfigure: (id) => configured.push(id),
    });
  function buttons(element) {
    if (!isValidElement(element)) return [];
    if (element.type === "button") return [element.props];
    return Children.toArray(element.props.children).flatMap(buttons);
  }
  function button(attr, value) {
    const row = buttons(render()).find(
      (props) => Object.hasOwn(props, attr) && props[attr] === value,
    );
    assert.ok(row, attr + " " + value);
    return row;
  }
  return {
    state,
    configured,
    button,
    html: () => renderToStaticMarkup(render()),
  };
}

test("all meeting scenarios are visible and configuring a row never toggles it", () => {
  const { html, state, configured, button } = fixture();
  assert.doesNotMatch(html(), /<details/);
  assert.match(html(), /Мой сценарий/);
  assert.match(html(), /Можно выбрать несколько/);
  state.activeIds = ["custom"];
  for (const id of ["terms", "ajtb-interview", "custom"]) {
    const settings = button("data-configure", id);
    assert.ok(settings["aria-label"]);
    settings.onClick();
  }
  assert.deepEqual(configured, ["terms", "ajtb-interview", "custom"]);
  assert.deepEqual(state.activeIds, ["custom"]);
});

test("switching one scenario preserves others and reset leaves the standard meeting", () => {
  const { html, state, button } = fixture();
  const row = (id) => button("data-mode", id);
  row("terms").onClick();
  row("custom").onClick();
  row("ajtb-interview").onClick();
  assert.equal(row("custom")["aria-pressed"], true);
  assert.match(
    html(),
    /В итогах всегда будут основные идеи, договорённости и задачи\./,
  );
  assert.doesNotMatch(
    html(),
    /Обычная встреча|data-configure="regular"|data-mode="regular"/,
  );
  row("custom").onClick();
  assert.deepEqual(state.activeIds, ["terms", "ajtb-interview"]);
  assert.equal(row("custom")["aria-pressed"], false);
  button("data-reset-modes", true).onClick();
  assert.deepEqual(state.activeIds, []);
  assert.match(
    html(),
    /В итогах всегда будут основные идеи, договорённости и задачи\./,
  );
});
