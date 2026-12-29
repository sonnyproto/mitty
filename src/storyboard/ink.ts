import type { InkPoint, StoryboardFrame, StoryboardMark, StoryboardShot } from "../types";

export const MAX_POINTS = 4096;
export const DEFAULT_WIDTH = 4;
export const INK_WIDTH = 640;

// Pointer coordinates include the canvas camera. The bounding box is the
// contained image after pan and zoom, with no bars or panel captions.
export function imagePoint(x: number, y: number, rect: Pick<DOMRect, "left" | "top" | "width" | "height">): InkPoint {
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return [clamp((x - rect.left) / rect.width), clamp((y - rect.top) / rect.height)];
}

export function appendPoint(points: InkPoint[], point: InkPoint, height: number, straight: boolean) {
  if (straight && points.length) points.length = 1;
  const last = points.at(-1);
  if (last && Math.hypot((point[0] - last[0]) * INK_WIDTH, (point[1] - last[1]) * height) < 0.65) return;
  // Retain both ends even during a very long pen gesture.
  if (points.length >= MAX_POINTS) {
    for (let i = 1; i < MAX_POINTS / 2; i++) points[i] = points[2 * i];
    points.length = MAX_POINTS / 2;
  }
  points.push(point);
}

// Keep the tangent and round caps identical to the flattened reference.
export function inkLines(mark: StoryboardMark, height: number): InkPoint[][] {
  const line = mark.points.map(([x, y]): InkPoint => [x * INK_WIDTH, y * height]);
  if (mark.tool !== "arrow" || line.length < 2) return [line];
  const tip = line[line.length - 1];
  let back = line.length - 2;
  while (back > 0 && Math.hypot(line[back][0] - tip[0], line[back][1] - tip[1]) < 12) back--;
  const dx = line[back][0] - tip[0], dy = line[back][1] - tip[1];
  if (line.every(([x, y]) => x === tip[0] && y === tip[1])) return [[tip]];
  const angle = dx || dy ? Math.atan2(dy, dx) : Math.PI;
  const length = 12 + 2 * (mark.width ?? DEFAULT_WIDTH);
  const wing = (a: number): InkPoint => [tip[0] + length * Math.cos(a), tip[1] + length * Math.sin(a)];
  return [line, [wing(angle - Math.PI / 6), tip, wing(angle + Math.PI / 6)]];
}

export function hitLine(lines: InkPoint[][], x: number, y: number, radius: number) {
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const [ax, ay] = line[i];
      const [bx, by] = line[i + 1] ?? line[i];
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= radius * radius) return true;
    }
  }
  return false;
}

export const framePath = (shot: StoryboardShot, frame: StoryboardFrame) =>
  frame === "start" ? shot.imagePath : shot.endImagePath;

interface Step {
  id: string;
  frame: StoryboardFrame;
  path?: string | null;
  before: StoryboardMark[];
  after: StoryboardMark[];
}

const onFrame = (shot: StoryboardShot, frame: StoryboardFrame) =>
  (shot.marks ?? []).filter(mark => mark.frame === frame);

// Use immutable mark identities so an external read or a replacement image
// cannot inherit the previous drawing's undo stack. Never undo the other frame.
export class InkHistory {
  private past: Step[] = [];
  private future: Step[] = [];

  // Share immutable steps and their samples with earlier board positions.
  fork() {
    const copy = new InkHistory();
    copy.past = this.past.slice();
    copy.future = this.future.slice();
    return copy;
  }

  private record(stack: Step[], step: Step) {
    stack.push(step);
    if (stack.length > 64) stack.shift();
  }

  edit(shot: StoryboardShot, frame: StoryboardFrame, after: StoryboardMark[]) {
    const path = framePath(shot, frame);
    this.record(this.past, { id: shot.id, frame, path, before: onFrame(shot, frame), after });
    this.future = this.future.filter(step => step.id !== shot.id || step.frame !== frame);
    return this.combine(shot, frame, after);
  }

  private combine(shot: StoryboardShot, frame: StoryboardFrame, marks: StoryboardMark[]) {
    return [...(shot.marks ?? []).filter(mark => mark.frame !== frame), ...marks];
  }

  private step(shot: StoryboardShot, frame: StoryboardFrame, redo: boolean) {
    const stack = redo ? this.future : this.past;
    const current = onFrame(shot, frame);
    for (let i = stack.length - 1; i >= 0; i--) {
      const step = stack[i];
      if (step.id !== shot.id || step.frame !== frame) continue;
      const expected = redo ? step.before : step.after;
      return step.path === framePath(shot, frame) && current.length === expected.length &&
        current.every((mark, index) => mark === expected[index]) ? i : -1;
    }
    return -1;
  }

  can(shot: StoryboardShot, frame: StoryboardFrame, redo = false) {
    return this.step(shot, frame, redo) >= 0;
  }

  apply(shot: StoryboardShot, frame: StoryboardFrame, redo = false) {
    const index = this.step(shot, frame, redo);
    if (index < 0) return;
    const [step] = (redo ? this.future : this.past).splice(index, 1);
    this.record(redo ? this.past : this.future, step);
    return this.combine(shot, frame, redo ? step.after : step.before);
  }
}
