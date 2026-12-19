import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) =>
  readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
test("Handy settings contain neither meet screens nor the processing bridge", () => {
  for (const f of ["src/App.tsx", "src/components/Sidebar.tsx"])
    assert.doesNotMatch(
      read(f),
      /ScenarioEditor|MeetingsView|useFlowBridge|useHintOverlay/,
    );
});
test("one frameless meeting surface is reused on tray access, hidden on close and has no extra hint window", () => {
  const lib = read("src-tauri/src/lib.rs"),
    panel = read("src-tauri/src/hint.rs");
  assert.equal(panel.match(/WebviewWindowBuilder::new/g)?.length, 1);
  assert.match(panel, /decorations\(false\)/);
  assert.doesNotMatch(panel, /meeting_hint|hint.html/);
  assert.match(lib, /hint::show\(tray.app_handle\(\)\)/);
  assert.match(lib, /api.prevent_close\(\);\s*let _res = window.hide/);
  assert.equal(
    read("src-tauri/src/tray.rs").match(/&meeting_panel_i,/g)?.length,
    2,
  );
});
test("only the meeting route owns the event bridge, both tabs stay mounted", () => {
  assert.match(
    read("src/main.tsx"),
    /getCurrentWindow\(\).label === "meeting_panel"/,
  );
  const ui = read("src/components/meetings/MeetingPanel.tsx");
  assert.equal(ui.match(/useFlowBridge\(\)/g)?.length, 1);
  assert.match(ui, /<MeetingsView/);
  assert.match(ui, /<ScenarioEditor/);
  assert.match(ui, /hidden=\{editing\}/);
  assert.match(ui, /hidden=\{!editing\}/);
  assert.doesNotMatch(
    read("src/components/meetings/MeetingsView.tsx"),
    /showMainWindowCommand/,
  );
});
