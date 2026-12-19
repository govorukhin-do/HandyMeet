import { useLayoutEffect } from "react";
import {
  currentMonitor,
  getCurrentWindow,
  PhysicalPosition,
  PhysicalSize,
} from "@tauri-apps/api/window";
import { cardOverflow, overlayGrowth } from "./growOverlay";

export function useGrowOverlay(enabled: boolean) {
  useLayoutEffect(() => {
    if (!enabled) return;
    const list = document.querySelector<HTMLElement>(
      ".hm-focus .hm-focus-fresh",
    );
    if (!list || typeof window.MutationObserver === "undefined") return;
    const panel = getCurrentWindow();
    let disposed = false;
    let timer: number | undefined;
    let measuring = false;
    let pending = false;
    let viewport = 0;
    const overflow = () =>
      cardOverflow(
        list.clientHeight,
        list.scrollHeight,
        !!list.querySelector(".hm-focus-card"),
      );
    const grow = async () => {
      if (disposed || !list.isConnected || !overflow()) return;
      const version = viewport;
      const [
        monitor,
        size,
        outer,
        position,
        scale,
        maximized,
        minimized,
        visible,
      ] = await Promise.all([
        currentMonitor(),
        panel.innerSize(),
        panel.outerSize(),
        panel.outerPosition(),
        panel.scaleFactor(),
        panel.isMaximized(),
        panel.isMinimized(),
        panel.isVisible(),
      ]);
      if (
        !monitor?.workArea ||
        disposed ||
        version !== viewport ||
        maximized ||
        minimized ||
        !visible ||
        !list.isConnected
      )
        return;
      const next = overlayGrowth(
        {
          size,
          outerHeight: outer.height,
          position,
          scale,
          workArea: monitor.workArea,
        },
        overflow(),
      );
      if (!next) return;
      if (next.y !== position.y) {
        await panel.setPosition(new PhysicalPosition(next.x, next.y));
        if (
          disposed ||
          version !== viewport ||
          !list.isConnected ||
          !overflow()
        )
          return;
      }
      await panel.setSize(new PhysicalSize(next.width, next.height));
    };
    const schedule = () => {
      if (disposed || timer !== undefined) return;
      if (measuring) {
        pending = true;
        return;
      }
      timer = window.setTimeout(() => {
        timer = undefined;
        measuring = true;
        void grow()
          .catch(() => {
            // If monitor information is unavailable the list remains scrollable.
          })
          .finally(() => {
            measuring = false;
            if (pending) {
              pending = false;
              schedule();
            }
          });
      }, 80);
    };
    // Only changes to the cards can request growth. A user's resize and
    // dragging the transcript divider must not trigger a resize feedback loop.
    const changes = new window.MutationObserver((records) => {
      if (
        records.some((r) => r.type === "characterData" || r.addedNodes.length)
      )
        schedule();
    });
    changes.observe(list, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    const resized = () => {
      viewport++;
      window.clearTimeout(timer);
      timer = undefined;
      pending = false;
    };
    window.addEventListener("resize", resized);
    schedule();
    return () => {
      disposed = true;
      changes.disconnect();
      window.removeEventListener("resize", resized);
      window.clearTimeout(timer);
    };
  }, [enabled]);
}
