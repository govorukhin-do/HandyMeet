type Position = { x: number; y: number };
type Bounds = { position: Position; size: { width: number; height: number } };
type WindowMetrics = Bounds & {
  outerHeight: number;
  scale: number;
  workArea: Bounds;
};

export function cardOverflow(
  clientHeight: number,
  scrollHeight: number,
  hasCards: boolean,
) {
  const overflow = scrollHeight - clientHeight;
  return hasCards && clientHeight > 0 && overflow > 1 ? overflow : 0;
}

// CSS measures the list in logical pixels. Tauri reports monitor and window
// geometry in physical pixels. Include any invisible native border in the cap.
export function overlayGrowth(
  { size, outerHeight, position, scale, workArea }: WindowMetrics,
  overflow: number,
) {
  if (
    !Number.isFinite(scale) ||
    scale <= 0 ||
    !Number.isFinite(overflow) ||
    overflow <= 1
  )
    return null;
  const frame = Math.max(0, outerHeight - size.height);
  const top = workArea.position.y;
  const bottom = top + workArea.size.height;
  const height = Math.min(
    workArea.size.height - frame,
    size.height + Math.ceil(Math.max(64, overflow) * scale),
  );
  if (height <= size.height) return null;
  return {
    x: position.x,
    y: Math.max(top, Math.min(position.y, bottom - height - frame)),
    width: size.width,
    height,
  };
}
