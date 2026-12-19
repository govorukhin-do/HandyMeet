import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const backend = "../../../src-tauri/src/";
const registry = read(backend + "lib.rs");
const commands = read(backend + "commands/meeting.rs");

test("the meeting panel can select an assistant for the current meeting via invoke", () => {
  for (const action of ["get", "set"]) {
    const name = "meeting_" + action + "_assistant";
    assert.ok(registry.includes("commands::meeting::" + name + ","));
    assert.ok(commands.includes("pub fn " + name + "("));
  }
});

test("Handy has distinct meeting sound, name and shortcut preferences", () => {
  const general = read("general/GeneralSettings.tsx");
  const sound = general.split('t("settings.sound.title")')[1];
  assert.ok(sound.includes("<MeetingAudioSource"));
  assert.ok(sound.includes("<OutputDeviceSelector"));
  assert.ok(general.includes("<MeetingPreferences"));
  for (const key of ["shortcuts", "audio_device"]) {
    for (const action of ["get", "set"]) {
      const name = "meeting_" + action + "_" + key;
      assert.ok(registry.includes("commands::meeting::" + name + ","));
      assert.ok(commands.includes("pub fn " + name + "("));
    }
  }
  assert.ok(commands.includes('"meeting-shortcuts-changed"'));
});
