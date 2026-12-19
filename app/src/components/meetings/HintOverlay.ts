import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

// One native window. Restore its normal preference when leaving compact hints.
const panelKey = "handymeet.overlay";
const focusKey = "handymeet.focusTop";
let pending = Promise.resolve();

export function useOverlaySetting(compact: boolean, quick = false) {
  const key = compact ? focusKey : panelKey;
  const [prefs, setPrefs] = useState(() => ({
    [focusKey]: localStorage.getItem(focusKey) !== "off",
    [panelKey]: localStorage.getItem(panelKey) === "on",
  }));
  const [failure, setFailure] = useState("");
  const [actual, setActual] = useState<boolean | null>(null);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const checked = quick || prefs[key];

  useEffect(() => {
    const current = ++generation.current;
    setFailure("");
    setActual(null);
    pending = pending.then(async () => {
      if (generation.current !== current) return;
      const panel = getCurrentWindow();
      try {
        await panel.setAlwaysOnTop(checked);
        if (!quick) localStorage.setItem(key, checked ? "on" : "off");
      } catch (error) {
        if (generation.current !== current) return;
        const value = await panel.isAlwaysOnTop().catch(() => false);
        if (generation.current !== current) return;
        setActual(value);
        setFailure(String(error));
      }
    });
    return () => {
      generation.current++;
    };
  }, [key, checked, retry, quick]);
  function change(value: boolean) {
    if (value === checked && failure) setRetry((n) => n + 1);
    setPrefs((previous) => ({ ...previous, [key]: value }));
  }
  return { checked: actual ?? checked, failure, change };
}
