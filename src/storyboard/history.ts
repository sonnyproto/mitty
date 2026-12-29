import type { StoryboardFrame, StoryboardMark, StoryboardShot } from "../types";
import { InkHistory } from "./ink.ts";

interface Position {
  shots: StoryboardShot[];
  selectedId: string | null;
  frame: StoryboardFrame;
  ink: InkHistory;
}

type Direction = "undo" | "redo";
interface Step {
  before: Position;
  after: Position;
  drawing?: Direction;
}

const LIMIT = 100;
const textFields = new Set(["scene", "title", "durationMs", "camera", "action", "dialogue", "sound", "notes"]);

// A saved revision is never part of a history position. Shots, their extra
// fields and stroke samples are immutable and shared between positions.
export class StoryboardHistory {
  private past: Step[] = [];
  private future: Step[] = [];
  private typing?: { field: keyof StoryboardShot; time: number };
  private current: Position;

  constructor(shots: StoryboardShot[]) {
    this.current = { shots, selectedId: shots[0]?.id ?? null, frame: "start", ink: new InkHistory() };
  }

  get position() { return this.current; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  endTyping() { this.typing = undefined; }

  select(id: string, frame: StoryboardFrame) {
    const shot = this.current.shots.find(item => item.id === id);
    if (!shot) return false;
    if (!shot.endImagePath) frame = "start";
    if (this.current.selectedId === id && this.current.frame === frame) return false;
    this.endTyping();
    this.current = { ...this.current, selectedId: id, frame };
    return true;
  }

  apply(direction: Direction) {
    const undo = direction === "undo";
    const step = (undo ? this.past : this.future).pop();
    if (!step) return false;
    this.endTyping();
    (undo ? this.future : this.past).push(step);
    const target = undo ? step.before : step.after;
    if (step.drawing) {
      // Retain this frame’s local redo even if a later, unrelated edit
      // branches the chronological history. Older ink steps may have expired.
      const { selectedId, frame } = step.after;
      const shot = this.current.shots.find(item => item.id === selectedId);
      const ink = this.current.ink.fork();
      if (shot && ink.apply(shot, frame, direction === step.drawing)) {
        this.current = { ...target, ink };
        return true;
      }
    }
    this.current = target;
    return true;
  }

  private commit(after: Position, field?: keyof StoryboardShot, drawing?: Direction) {
    const before = this.current;
    const now = Date.now();
    const last = this.past.at(-1);
    if (field && last && this.typing?.field === field && now - this.typing.time < 1000 &&
        last.after.selectedId === after.selectedId) {
      const value = (position: Position) => position.shots.find(item => item.id === after.selectedId)?.[field] ?? "";
      if (value(last.before) === value(after)) {
        this.past.pop();
        this.current = last.before;
        this.endTyping();
        return true;
      }
      last.after = after;
    } else {
      this.past.push({ before, after, drawing });
      if (this.past.length > LIMIT) this.past.shift();
    }
    this.typing = field ? { field, time: now } : undefined;
    this.future.length = 0;
    this.current = after;
    return true;
  }

  edit(shots: StoryboardShot[], id = this.current.selectedId) {
    if (shots === this.current.shots || (shots.length === this.current.shots.length &&
        shots.every((shot, i) => shot === this.current.shots[i]))) return false;
    const selected = shots.find(shot => shot.id === id) ?? shots[0];
    const frame = selected?.id === this.current.selectedId && selected.endImagePath ? this.current.frame : "start";
    return this.commit({ ...this.current, shots, selectedId: selected?.id ?? null, frame });
  }

  patch(index: number, patch: Partial<StoryboardShot>) {
    const shot = this.current.shots[index];
    const keys = Object.keys(patch) as (keyof StoryboardShot)[];
    if (!shot || keys.every(key => shot[key] === patch[key])) return false;
    const shots = this.current.shots.slice();
    shots[index] = { ...shot, ...patch };
    const field = keys.length === 1 && textFields.has(keys[0]) ? keys[0] : undefined;
    const frame = patch.endImagePath ? "end" : !shots[index].endImagePath ? "start" : this.current.frame;
    return this.commit({ ...this.current, shots, selectedId: shot.id, frame }, field);
  }

  // When a drawing button targets the last chronological action, consume
  // that very step. Otherwise edit only this frame, leaving later work intact.
  private drawingStep(shot: StoryboardShot, frame: StoryboardFrame, action: Direction) {
    const matches = (step?: Step) => step?.drawing && step.after.selectedId === shot.id && step.after.frame === frame;
    const next = this.future.at(-1), previous = this.past.at(-1);
    if (matches(next) && next?.drawing === action) return "redo";
    if (matches(previous) && previous?.drawing !== action) return "undo";
  }

  canDraw(shot: StoryboardShot, frame: StoryboardFrame, action: Direction) {
    return !!this.drawingStep(shot, frame, action) || this.current.ink.can(shot, frame, action === "redo");
  }

  draw(shot: StoryboardShot, frame: StoryboardFrame, action: Direction | StoryboardMark[]) {
    const index = this.current.shots.indexOf(shot);
    if (index < 0) return false;
    if (!Array.isArray(action)) {
      const step = this.drawingStep(shot, frame, action);
      if (step) return this.apply(step);
    }
    const ink = this.current.ink.fork();
    const marks = Array.isArray(action) ? ink.edit(shot, frame, action) : ink.apply(shot, frame, action === "redo");
    if (!marks) return false;
    const shots = this.current.shots.slice();
    shots[index] = { ...shot, marks };
    return this.commit({ shots, selectedId: shot.id, frame, ink }, undefined, action === "undo" ? "undo" : "redo");
  }
}
