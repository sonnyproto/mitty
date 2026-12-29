import type { HistoryDirection } from "./historyShortcuts";

export type Caret = { field: string; start: number; end: number };
type Snapshot = { text: string; caret: Caret };
type Step = { before: Snapshot; after: Snapshot };

const MAX_EDITS = 100;
const MAX_CODE_UNITS = 4 * 1024 * 1024; // 8 MiB of UTF-16
const TYPING = new Set(["insertText", "deleteContentBackward", "deleteContentForward", "insertCompositionText"]);

// Store the authored Markdown, including whitespace and virtual profile fields.
// One typing burst or IME composition becomes one edit. A disk replacement is
// a new base even if the same editor remains mounted.
export class DocumentHistory {
  private past: Step[] = [];
  private future: Step[] = [];
  private group?: { type: string; time: number };
  text: string;

  constructor(text: string) { this.text = text; }
  get canUndo() { return !!this.past.length; }
  get canRedo() { return !!this.future.length; }

  sync(text: string) {
    if (this.text === text) return;
    this.text = text;
    this.past = [];
    this.future = [];
    this.group = undefined;
  }

  edit(text: string, before: Caret, after: Caret, type: string, time: number) {
    if (this.text === text) return;
    const step = this.past.at(-1);
    const continuing = step && this.group && this.group.type === type && step.after.caret.field === before.field &&
      (type === "insertCompositionText" || (time - this.group.time < 1000 &&
        before.start === before.end && before.start === step.after.caret.end));
    if (continuing) {
      step.after = { text, caret: after };
      if (text === step.before.text) this.past.pop();
    } else {
      this.past.push({ before: { text: this.text, caret: before }, after: { text, caret: after } });
      // Limit retained UTF-16 data as well as the number of operations.
      let size = 0;
      for (let i = this.past.length - 1; i >= 0; --i) {
        size += this.past[i].before.text.length;
        if (this.past.length - i > MAX_EDITS || (size > MAX_CODE_UNITS && i < this.past.length - 1)) {
          this.past.splice(0, i + 1);
          break;
        }
      }
    }
    this.text = text;
    this.group = TYPING.has(type) ? { type, time } : undefined;
    this.future = [];
  }

  breakGroup() { this.group = undefined; }

  step(direction: HistoryDirection) {
    const undo = direction === "undo";
    const step = (undo ? this.past : this.future).pop();
    if (!step) return;
    (undo ? this.future : this.past).push(step);
    this.breakGroup();
    const snapshot = undo ? step.before : step.after;
    this.text = snapshot.text;
    return snapshot;
  }
}
