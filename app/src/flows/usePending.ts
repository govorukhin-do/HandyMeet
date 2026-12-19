import { useEffect, useRef, useState } from "react";

// Callers always display actual results immediately, independently of the indicator.
export function usePending(busy: boolean) {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (busy === shown) return;
    const id = window.setTimeout(
      () => {
        if (busy) since.current = Date.now();
        setShown(busy);
      },
      busy ? 300 : Math.max(0, since.current + 300 - Date.now()),
    );
    return () => window.clearTimeout(id);
  }, [busy, shown]);
  return shown;
}
