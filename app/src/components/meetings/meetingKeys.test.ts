import test from "node:test";
import assert from "node:assert/strict";
import { bindKeys, type KeyAdapter } from "./meetingKeys.ts";

test("press toggles only once until release and only owned shortcuts are released", async () => {
  const stack: string[] = [];
  const map = new Map<string, (e: { state: "Pressed" | "Released" }) => void>();
  const adapter: KeyAdapter = {
    isRegistered: async () => false,
    register: async (k, f) => {
      map.set(k, f);
    },
    unregister: async (k) => {
      stack.push(k);
    },
  };
  const keys = bindKeys(
    adapter,
    (key) => stack.push(key),
    (error) => assert.fail(String(error)),
  );
  await keys.ready;
  const press = map.get("Ctrl+Alt+R")!;
  press({ state: "Pressed" });
  press({ state: "Pressed" });
  press({ state: "Released" });
  press({ state: "Pressed" });
  assert.deepEqual(stack, ["record", "record"]);
  stack.length = 0;
  await keys.dispose();
  press({ state: "Released" });
  press({ state: "Pressed" });
  assert.deepEqual(stack.sort(), ["Ctrl+Alt+P", "Ctrl+Alt+R"]);
});
test("a conflict on the second shortcut releases only the previously registered shortcut", async () => {
  const removed: string[] = [],
    errors: string[] = [];
  const keys = bindKeys(
    {
      isRegistered: async (key) => key.endsWith("P"),
      register: async () => {},
      unregister: async (k) => {
        removed.push(k);
      },
    },
    () => {},
    (error) => errors.push(String(error)),
  );
  await keys.ready;
  await keys.dispose();
  assert.deepEqual(removed, ["Ctrl+Alt+R"]);
  assert.equal(errors.length, 1);
});
test("a failed registration releases the previous binding even if cleanup also fails", async () => {
  const removed: string[] = [],
    errors: string[] = [];
  const keys = bindKeys(
    {
      isRegistered: async () => false,
      register: async (key) => {
        if (key.endsWith("P")) throw Error("denied");
      },
      unregister: async (k) => {
        removed.push(k);
        throw Error("busy");
      },
    },
    () => {},
    (error) => errors.push(String(error)),
  );
  await keys.ready;
  await keys.dispose();
  assert.deepEqual(removed, ["Ctrl+Alt+R"]);
  assert.equal(errors.length, 2);
});
test("registration resolving after unmount cannot leave a live handler", async () => {
  let finish = () => {};
  const removed: string[] = [];
  const keys = bindKeys(
    {
      isRegistered: async () => false,
      register: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      unregister: async (k) => {
        removed.push(k);
      },
    },
    () => assert.fail(),
    () => assert.fail(),
  );
  await Promise.resolve();
  const end = keys.dispose();
  finish();
  await end;
  assert.deepEqual(removed, ["Ctrl+Alt+R"]);
});
