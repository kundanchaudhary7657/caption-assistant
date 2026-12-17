import { DatabaseSync } from "node:sqlite";
import type { Caption } from "../../../packages/shared/protocol";
export class History {
  db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db
      .exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS captions(id TEXT PRIMARY KEY,session TEXT,speaker TEXT,text TEXT,at INTEGER,rev INTEGER,final INTEGER);
CREATE TABLE IF NOT EXISTS sent_captions(id TEXT PRIMARY KEY, text TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS timeline ON captions(session,at);
UPDATE captions SET final=1 WHERE final=0`);
  }
  save(r: Caption) {
    return this.db
      .prepare(
        `INSERT INTO captions VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text,speaker=excluded.speaker,rev=excluded.rev,final=excluded.final WHERE excluded.rev>captions.rev AND excluded.session=captions.session`,
      )
      .run(r.id, r.session, r.speaker, r.text, r.at, r.rev, +r.final).changes;
  }
  unsent(session: string) {
    return this.db
      .prepare(
        `SELECT c.*, s.text AS sentText FROM captions c
      LEFT JOIN sent_captions s ON s.id=c.id
      WHERE c.session=? AND (s.id IS NULL OR c.text<>s.text)
      ORDER BY c.at,c.rowid`,
      )
      .all(session)
      .map((r) => ({ ...r, final: !!r.final })) as (Caption & {
      sentText: string | null;
    })[];
  }
  confirm(batch: Caption[]) {
    // Use the snapshots from the click, even if Meet has since revised the live row.
    const save = this.db.prepare(
      "INSERT OR REPLACE INTO sent_captions(id,text) VALUES(?,?)",
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const row of batch) save.run(row.id, row.text);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  sessions() {
    return this.db
      .prepare(
        "SELECT session,min(at) at FROM captions GROUP BY session ORDER BY at DESC",
      )
      .all() as { session: string; at: number }[];
  }
  read(session: string, limit = -1) {
    return this.db
      .prepare(
        "SELECT * FROM captions WHERE session=? ORDER BY at DESC,rowid DESC LIMIT ?",
      )
      .all(session, limit)
      .reverse()
      .map((r) => ({ ...r, final: !!r.final })) as Caption[];
  }
}
