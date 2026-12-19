export type KeyAction = "record" | "pause";
export type KeyAdapter = {
  isRegistered: (key: string) => Promise<boolean>;
  register: (
    key: string,
    handler: (e: { state: "Released" | "Pressed" }) => void,
  ) => Promise<void>;
  unregister: (key: string) => Promise<void>;
};
const shortcuts = [
  ["Ctrl+Alt+R", "record"],
  ["Ctrl+Alt+P", "pause"],
] as const;

export function bindKeys(
  api: KeyAdapter,
  action: (key: KeyAction) => void,
  report: (error: unknown) => void,
) {
  let active = true;
  const registered: string[] = [];
  async function release() {
    for (const shortcut of registered.splice(0)) {
      try {
        await api.unregister(shortcut);
      } catch (e) {
        report(e);
      }
    }
  }
  const ready = (async () => {
    try {
      for (const [key, name] of shortcuts) {
        if (!active) return;
        if (await api.isRegistered(key)) throw Error(key);
        if (!active) return;
        let held = false;
        await api.register(key, (event) => {
          if (!active) return;
          const pressed = event.state === "Pressed";
          if (pressed && !held) action(name);
          held = pressed;
        });
        registered.push(key);
      }
    } catch (e) {
      if (active) report(e);
      active = false;
      await release();
    }
  })();
  return {
    ready,
    dispose: async () => {
      active = false;
      await ready;
      await release();
    },
  };
}
