import type { Camera, StoryboardShot } from "../types";

export interface Point { x: number; y: number }
export interface Box extends Point { width: number; height: number }

// One strip of the director's book. A second still extends the strip without
// shrinking either drawing surface. Camera coordinates never enter the shot.
const HEIGHT = 274;
const ROW = HEIGHT + 54;
export function layoutShots(shots: StoryboardShot[]): Box[] {
  return shots.map((shot, i) => ({
    x: shot.canvasX ?? 0, y: shot.canvasY ?? i * ROW,
    width: shot.endImagePath ? 1100 : 680, height: HEIGHT,
  }));
}

// Once the director has moved a strip, keep the other strips where they
// appear when a sequence edit changes their automatic row numbers.
export function preserveLayout(shots: StoryboardShot[]) {
  if (!shots.some(shot => shot.canvasX !== undefined)) return shots;
  return shots.map((shot, i) => shot.canvasX !== undefined ? shot :
    { ...shot, canvasX: 0, canvasY: i * ROW });
}

export function removeShot(shots: StoryboardShot[], index: number) {
  const next = preserveLayout(shots).filter((_, i) => i !== index);
  return { shots: next, selectedId: next[Math.min(index, next.length - 1)]?.id ?? null };
}

// Preserve the placement of existing strips once a shot has been positioned
// by hand. Place a new strip below the insertion point, skipping occupied rows.
export function insertShot(shots: StoryboardShot[], at: number, item: StoryboardShot) {
  if (!shots.some(shot => shot.canvasX !== undefined)) {
    return [...shots.slice(0, at), item, ...shots.slice(at)];
  }
  const boxes = layoutShots(shots);
  const anchor = boxes[at - 1];
  const x = anchor?.x ?? 0;
  let y = anchor ? anchor.y + ROW : 0;
  const { width } = layoutShots([item])[0];
  const next = preserveLayout(shots);
  for (const box of boxes.sort((a, b) => a.y - b.y)) {
    if (x + width > box.x && x < box.x + box.width && y + HEIGHT > box.y && y < box.y + box.height) {
      y = box.y + ROW;
    }
  }
  next.splice(at, 0, { ...item, canvasX: x, canvasY: y });
  return next;
}

export function zoomAt(camera: Camera, point: Point, scale: number): Camera {
  const zoom = Math.min(4, Math.max(0.001, scale));
  const ratio = zoom / camera.zoom;
  return { x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio, zoom };
}

export function frameBoxes(boxes: Box[], width: number, height: number, top = false): Camera {
  let left = Infinity, right = -Infinity, upper = Infinity, lower = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    upper = Math.min(upper, box.y);
    right = Math.max(right, box.x + box.width);
    lower = Math.max(lower, box.y + box.height);
  }
  const zoom = Math.max(0.001, Math.min(1.25, (width - 48) / (right - left), (height - 48) / (lower - upper)));
  return { zoom, x: (width - (left + right) * zoom) / 2,
    y: top ? 24 - upper * zoom : (height - (upper + lower) * zoom) / 2 };
}

// Attach arrows to facing edges, including right-to-left and upward moves.
// For a vertical run, keep the guide aligned with the first picture.
export function guidePath(from: Box, to: Box) {
  const dx = to.x + to.width / 2 - from.x - from.width / 2;
  const dy = to.y + to.height / 2 - from.y - from.height / 2;
  if (Math.abs(dx) - (from.width + to.width) / 2 > Math.abs(dy) - (from.height + to.height) / 2) {
    const x1 = from.x + (dx > 0 ? from.width + 5 : -5);
    const x2 = to.x + (dx > 0 ? -8 : to.width + 8);
    const y1 = from.y + from.height / 2, y2 = y1 + dy, mid = (x1 + x2) / 2;
    return `M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`;
  }
  const y1 = from.y + (dy > 0 ? from.height + 5 : -5);
  const y2 = to.y + (dy > 0 ? -8 : to.height + 8);
  // Left padding, the circled shot number gutter and half the picture width.
  const center = 16 + 28 + 384 / 2;
  const x1 = from.x + center, x2 = to.x + center, mid = (y1 + y2) / 2;
  return `M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}`;
}
