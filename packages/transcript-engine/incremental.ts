import type { Caption } from "../shared/protocol";
export function reconcile(old: string, next: string) {
  if (next.startsWith(old)) return next;
  const a = old.split(" "),
    b = next.split(" ");
  if (a[0] !== b[0] && a.length >= 6)
    for (let i = Math.min(a.length - 1, b.length - 1, 64); i >= 4; i--) {
      if (a.slice(-i).join(" ") === b.slice(0, i).join(" "))
        return old + " " + b.slice(i).join(" ");
    }
  return next;
}
export class Engine<K> {
  rows = new Map<K, Caption>();
  constructor(
    public session: string,
    public emit: (row: Caption) => void,
  ) {}
  update(key: K, speaker: string, value: string) {
    const text = value.replace(/\s+/g, " ").trim();
    if (!text) return;
    let prev = this.rows.get(key);
    if (prev && speaker && prev.speaker && speaker !== prev.speaker) {
      this.finish(key);
      prev = undefined;
    }
    const row = {
      id: prev?.id ?? crypto.randomUUID(),
      session: this.session,
      speaker: speaker || prev?.speaker || "",
      at: prev?.at ?? Date.now(),
      rev: (prev?.rev ?? 0) + 1,
      text: prev ? reconcile(prev.text, text) : text,
      final: false,
    };
    if (prev?.speaker === row.speaker && prev.text === row.text) return;
    this.rows.set(key, row);
    this.emit(row);
  }
  finish(key: K) {
    const row = this.rows.get(key);
    if (row) {
      this.rows.delete(key);
      this.emit({ ...row, rev: row.rev + 1, final: true });
    }
  }
}
