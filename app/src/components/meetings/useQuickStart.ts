import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef } from "react";
import {
  getCurrentWindow,
  LogicalSize,
  PhysicalPosition,
  type PhysicalSize,
} from "@tauri-apps/api/window";

// Match the minimum inner size in src-tauri/src/hint.rs. Keep native pixels
// for the saved window so moving the launcher doesn't move the full panel.
const normal = { minWidth: 398, minHeight: 440 };
const width = 324,
  height = 56;
type Bounds = {
  size: PhysicalSize;
  position: PhysicalPosition;
  maximized: boolean;
};

type PanelAction =
  | "focus"
  | "blur"
  | "minimized"
  | "taskbar-minimized"
  | "taskbar"
  | "tray";

export function useQuickStart(
  setQuick: (value: boolean) => void,
  quick: boolean,
  enabled: boolean,
  report: (error: unknown) => void,
) {
  // A tray request can arrive in the middle of a series of native resize calls.
  // Finish that transaction before restoring the original bounds.
  const chain = useRef(Promise.resolve());
  const schedule = useCallback((work: () => Promise<void>) => {
    const next = chain.current.then(work);
    chain.current = next.catch(() => {});
    return next;
  }, []);
  const saved = useRef<Bounds | null>(null);
  const restoreBounds = useCallback(async () => {
    const previous = saved.current;
    if (!previous) return;
    const panel = getCurrentWindow();
    await panel.setSizeConstraints(normal);
    await panel.setPosition(previous.position);
    await panel.setSize(previous.size);
    if (previous.maximized) await panel.maximize();
    saved.current = null;
    setQuick(false);
  }, [setQuick]);
  const shrink = useCallback(async () => {
    if (saved.current) return;
    const panel = getCurrentWindow();
    const maximized = await panel.isMaximized();
    if (maximized) await panel.unmaximize();
    try {
      const [size, position, scale] = await Promise.all([
        panel.innerSize(),
        panel.outerPosition(),
        panel.scaleFactor(),
      ]);
      saved.current = { size, position, maximized };
      await panel.setSizeConstraints({
        minWidth: width,
        maxWidth: width,
        minHeight: height,
        maxHeight: height,
      });
      await panel.setSize(new LogicalSize(width, height));
      await panel.setPosition(
        new PhysicalPosition(
          position.x + size.width - Math.round(width * scale),
          position.y,
        ),
      );
      setQuick(true);
    } catch (error) {
      if (saved.current) await restoreBounds();
      else if (maximized) await panel.maximize();
      throw error;
    }
  }, [restoreBounds, setQuick]);
  const restore = useCallback(
    () => schedule(restoreBounds),
    [schedule, restoreBounds],
  );
  const resetIdle = useRef<() => void>(() => {});
  useEffect(() => {
    if (!enabled || quick) return;
    const panel = getCurrentWindow();
    let timer: number;
    let generation = 0;
    function reset() {
      window.clearTimeout(timer);
      const current = ++generation;
      timer = window.setTimeout(() => {
        void schedule(async () => {
          if (current !== generation || saved.current) return;
          if (!(await panel.isVisible()) || (await panel.isMinimized())) return;
          if (current === generation) await shrink();
        }).catch(report);
      }, 180_000);
    }
    const events = ["pointerdown", "pointermove", "wheel", "keydown", "input"];
    for (const name of events)
      window.addEventListener(name, reset, { capture: true, passive: true });
    resetIdle.current = reset;
    reset();
    return () => {
      generation++;
      resetIdle.current = () => {};
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, reset, true);
    };
  }, [enabled, quick, report, schedule, shrink]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | undefined;
    let generation = 0;
    let taskbarMinimize = false;
    const panel = getCurrentWindow();
    const subscription = listen<PanelAction>(
      "meeting-panel-action",
      ({ payload: action }) => {
        if (!active) return;
        // The final blur can arrive after the shell sent its minimize event.
        // Keep that more specific event until we have handled the pair.
        if (taskbarMinimize && (action === "blur" || action === "minimized"))
          return;
        taskbarMinimize = action === "taskbar-minimized";
        window.clearTimeout(timer);
        const current = ++generation;
        if (action === "focus") {
          resetIdle.current();
          return;
        }
        if (action === "tray" || action === "taskbar") {
          resetIdle.current();
          void restore().catch(report);
          return;
        }
        // Windows may deliver both resize and blur while minimizing. Wait until
        // the window is stable before reading its position or applying constraints.
        timer = window.setTimeout(() => {
          void schedule(async () => {
            const valid = () => active && current === generation;
            if (!valid() || !(await panel.isVisible())) return;
            const minimized = await panel.isMinimized();
            if (!valid()) return;
            if (minimized) {
              await invoke<void>("meeting_wake_panel");
              if (!active || !(await panel.isVisible())) return;
              if (saved.current && action === "taskbar-minimized") {
                await restoreBounds();
                await panel.setFocus();
                return;
              }
            } else return; // Losing focus alone must leave the full panel open.
            if (valid() && !saved.current) await shrink();
          })
            .catch(report)
            .finally(() => {
              if (current === generation) taskbarMinimize = false;
            });
        }, 75);
      },
    );
    void subscription.catch(report);
    return () => {
      active = false;
      window.clearTimeout(timer);
      void subscription.then((stop) => stop()).catch(report);
    };
  }, [enabled, report, restore, restoreBounds, schedule, shrink]);
  return { restore };
}
