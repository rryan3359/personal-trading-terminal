/**
 * lib/drawing-multiselect.ts — canvas multi-select set (TV Parity
 * pass, Stage C).
 *
 * Pure state, no React, no chart access: Chart owns one instance in
 * a ref and mirrors the ids into React state via onChange (so the
 * floating bar can render the multi mode). The PRIMARY selection
 * stays where it always was — SelectedOverlayState in the drawing
 * controller (refreshSelected); this module only tracks the SET.
 * Order is insertion order; the last member is the natural primary
 * when one has to be picked (delete the primary, toggle one off).
 *
 * Deliberately separate from the ObjectList checkbox set (G-08):
 * that set lives in the controller for the list panel's batch
 * actions; this set is the canvas Ctrl/Shift+click selection for
 * the floating bar's batch actions. They do not sync.
 */
export class DrawingMultiSelect {
  private ids: string[] = [];
  private readonly onChange: (ids: string[]) => void;

  constructor(onChange?: (ids: string[]) => void) {
    this.onChange = onChange ?? (() => {});
  }

  getIds(): string[] {
    return [...this.ids];
  }

  size(): number {
    return this.ids.length;
  }

  has(id: string): boolean {
    return this.ids.includes(id);
  }

  /** Toggle membership; returns true when the id is in the set now. */
  toggle(id: string): boolean {
    if (this.has(id)) {
      this.ids = this.ids.filter((x) => x !== id);
    } else {
      this.ids = [...this.ids, id];
    }
    this.emit();
    return this.has(id);
  }

  add(id: string): void {
    if (!this.has(id)) {
      this.ids = [...this.ids, id];
      this.emit();
    }
  }

  /** Replace the whole set (plain click, draw end, clone, list row).
   *  No-ops (no emit) when the set is already exactly this. */
  replace(ids: string[]): void {
    if (
      this.ids.length === ids.length &&
      this.ids.every((id, i) => id === ids[i])
    ) {
      return;
    }
    this.ids = [...ids];
    this.emit();
  }

  remove(id: string): void {
    if (this.has(id)) {
      this.ids = this.ids.filter((x) => x !== id);
      this.emit();
    }
  }

  removeMany(ids: string[]): void {
    const gone = new Set(ids);
    const next = this.ids.filter((x) => !gone.has(x));
    if (next.length !== this.ids.length) {
      this.ids = next;
      this.emit();
    }
  }

  clear(): void {
    if (this.ids.length > 0) {
      this.ids = [];
      this.emit();
    }
  }

  private emit(): void {
    this.onChange([...this.ids]);
  }
}
