// Pure framework-free Undo/Redo dissection history stack (up to 100 operations).
// Stores lightweight reversible state deltas keyed strictly by logical `structure_id`
// (never BatchedMesh instance index) so history survives LOD0 <-> LOD1 transitions cleanly.

export const MAX_HISTORY_STEPS = 100;

export class DissectionHistory {
  constructor(maxSteps = MAX_HISTORY_STEPS) {
    this.maxSteps = maxSteps;
    this.undoStack = [];
    this.redoStack = [];
  }

  /**
   * Push a reversible operation `{ type, label, before, after, coalesceKey? }`.
   * New edits clear the redo branch; repeated slider/layer drags sharing the same
   * `coalesceKey` within 600 ms collapse into a single undo step.
   */
  push(entry) {
    const now = entry.timestamp ?? Date.now();
    const record = { ...entry, timestamp: now };
    this.redoStack.length = 0;

    if (record.coalesceKey && this.undoStack.length > 0) {
      const top = this.undoStack[this.undoStack.length - 1];
      if (top.coalesceKey === record.coalesceKey && now - top.timestamp <= 600) {
        top.after = record.after;
        top.timestamp = now;
        return;
      }
    }

    this.undoStack.push(record);
    if (this.undoStack.length > this.maxSteps) {
      this.undoStack.shift();
    }
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  undo() {
    if (!this.canUndo()) return null;
    const entry = this.undoStack.pop();
    this.redoStack.push(entry);
    return entry;
  }

  redo() {
    if (!this.canRedo()) return null;
    const entry = this.redoStack.pop();
    this.undoStack.push(entry);
    return entry;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }

  summary() {
    return {
      undoCount: this.undoStack.length,
      redoCount: this.redoStack.length,
      canUndo: this.canUndo(),
      canRedo: this.canRedo(),
      lastLabel: this.undoStack.length ? this.undoStack[this.undoStack.length - 1].label : "",
    };
  }
}
