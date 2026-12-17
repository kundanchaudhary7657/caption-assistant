import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import WebSocket from "ws";
import { Engine, reconcile } from "../packages/transcript-engine/incremental";
import {
  format,
  prepare,
  prompt,
} from "../packages/transcript-engine/question-detector";
import { sign } from "../packages/shared/protocol";
import { History } from "../apps/desktop/electron/database";
import { listen } from "../apps/desktop/electron/websocket-server";
import { observe } from "../apps/chrome-extension/content/meet-capture";
import {
  submit,
  conversation,
} from "../apps/chrome-extension/content/chatgpt-integration";
const uuid = () => crypto.randomUUID();
const row = {
  session: uuid(),
  id: uuid(),
  speaker: "Sam",
  text: "What is your role?",
  at: 10,
  rev: 1,
  final: false,
};
test("growth, correction, duplicate, final, repeated sentence and new speaker", () => {
  const out: any[] = [];
  const engine = new Engine(row.session, (r) => out.push(r));
  for (const t of ["Tell", "Tell me", "Tell me", "Tell us"])
    engine.update(1, "A", t);
  assert.equal(out.length, 3);
  assert.equal(out[0].id, out[2].id);
  engine.update(1, "B", "Tell us");
  engine.finish(1);
  assert.equal(out[3].final, true);
  assert.notEqual(out[3].id, out[4].id);
  assert.equal(out[5].final, true);
});
test("rolling overlap and repeated words", () => {
  assert.equal(
    reconcile("one two three four five six", "three four five six seven"),
    "one two three four five six seven",
  );
  assert.equal(reconcile("very", "very very good"), "very very good");
});
test("SQLite restart, idempotency, ordering and stale replay", () => {
  const file = join(mkdtempSync(join(tmpdir(), "caption-")), "test.db");
  let db = new History(file);
  db.save(row);
  db.save({ ...row, rev: 2, text: "fixed" });
  db.save(row);
  db.save({ ...row, id: uuid(), at: 1 });
  db.db.close();
  db = new History(file);
  assert.deepEqual(
    db.read(row.session).map((r) => r.text),
    [row.text, "fixed"],
  );
  assert.equal(db.sessions().length, 1);
  db.db.close();
});
test("incremental sends survive restarts, concurrent updates and separate sessions", () => {
  const path = join(mkdtempSync(join(tmpdir(), "progress-")), "history.db");
  let db = new History(path);
  const rows = Array.from({ length: 22 }, (_, i) => ({
    ...row,
    id: uuid(),
    text: "Caption " + i,
  }));
  for (const r of rows) db.save(r);
  const first = prepare(db.unsent(row.session));
  assert.equal(first.message, prompt + "\n" + format(rows));
  assert.equal(prepare(db.unsent(row.session)).message, first.message);
  db.save({ ...rows[21], text: "Caption 21 continued", rev: 2 });
  db.save({ ...row, id: uuid(), speaker: "You", text: "New line" });
  db.confirm(first.batch);
  db.db.close();
  db = new History(path);
  const second = prepare(db.unsent(row.session));
  assert.equal(second.message, prompt + "\nSam: continued\nYou: New line");
  db.confirm(second.batch);
  db.save({ ...rows[21], text: "Caption 21 continued", rev: 3, final: true });
  assert.deepEqual(db.unsent(row.session), []);
  assert.equal(db.read(row.session).length, 23);
  const other = { ...row, id: uuid(), session: uuid() };
  db.save(other);
  assert.equal(db.unsent(other.session).length, 1);
  db.db.close();
});
test("revisions and message limit", () => {
  assert.equal(
    prepare([{ ...row, sentText: "Old" }]).message,
    prompt + "\nSam: [Correction] What is your role?",
  );
  const big = prepare(
    [1, 2].map(() => ({
      ...row,
      id: uuid(),
      sentText: null,
      text: "x".repeat(60000),
    })),
  );
  assert.equal(big.batch.length, 1);
  assert.ok(big.more);
});
const tick = () => new Promise((r) => setTimeout(r, 5));
test("Meet fixture isolates captions, observes edits and removal", async () => {
  const { window: w } = new JSDOM(
    '<div class="ygicle">private chat</div><div role="region" aria-label="Captions"><div class="nMcdL"><span class="NWpY1d">Ada</span><div class="ygicle">Hello</div></div></div>',
  );
  globalThis.MutationObserver = w.MutationObserver;
  const rows: any[] = [];
  const close = observe(
    w.document,
    new Engine(uuid(), (r) => rows.push(r)),
    () => {},
  );
  w.document.querySelector(".nMcdL .ygicle")!.firstChild!.nodeValue =
    "Hello world";
  await tick();
  w.document.querySelector(".nMcdL")!.remove();
  await tick();
  close();
  assert.deepEqual(
    rows.map((r) => r.text),
    ["Hello", "Hello world", "Hello world"],
  );
  assert.equal(rows[2].final, true);
  assert.equal(rows[1].speaker, "Ada");
});
test("identify saved conversations only", () => {
  assert.equal(conversation("https://chatgpt.com/"), null);
  assert.equal(conversation("https://example.com/c/x"), null);
  assert.equal(conversation("https://chatgpt.com/c/abc?x"), "/c/abc");
});
test("draft, busy, insertion, verified submission and duplicate protection", async () => {
  const { window: w } = new JSDOM(
    '<textarea id="prompt-textarea">draft</textarea><button data-testid="send-button"></button>',
    { url: "https://chatgpt.com/c/x" },
  );
  Object.assign(globalThis, {
    window: w,
    document: w.document,
    location: w.location,
    HTMLTextAreaElement: w.HTMLTextAreaElement,
    Event: w.Event,
  });
  const box = document.querySelector("textarea")!,
    button = document.querySelector("button")!;
  let clicks = 0;
  button.onclick = () => {
    clicks++;
    const item = document.createElement("div");
    item.dataset.messageAuthorRole = "user";
    item.textContent = box.value;
    document.body.append(item);
    box.value = "";
  };
  const run = () => submit("question", "/c/x", 300);
  assert.equal((await run()).error, "Unsent draft present");
  assert.equal(box.value, "draft");
  box.value = "";
  button.dataset.testid = "stop-button";
  assert.equal((await run()).error, "ChatGPT is generating an answer");
  button.dataset.testid = "send-button";
  assert.equal((await run()).sent, true);
  assert.equal(document.querySelector("div")?.textContent, "question");
  assert.equal((await run()).error, "Duplicate send blocked");
  assert.equal(clicks, 1);
  button.onclick = () => {
    clicks++;
  };
  assert.match((await submit("next", "/c/x", 120)).error!, /unconfirmed/);
  assert.equal(clicks, 2);
  assert.equal(
    (await submit("next", "/c/x", 120)).error,
    "Duplicate send blocked",
  );
});
test("authenticated reconnect, acknowledgement and replay", async (t) => {
  const db = new History(":memory:"),
    { server } = listen("test", db, () => {}, 0);
  await once(server, "listening");
  t.after(() => {
    server.clients.forEach((c) => c.terminate());
    server.close();
    db.db.close();
  });
  for (let i = 0; i < 2; i++) {
    const ws = new WebSocket("ws://127.0.0.1:" + server.address().port, {
      origin: "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa",
    });
    await once(ws, "open");
    async function exchange(data: string) {
      ws.send(data);
      return JSON.parse(String((await once(ws, "message"))[0]));
    }
    const nonce = uuid(),
      { challenge, proof } = await exchange(nonce);
    assert.equal(proof, await sign("test", "host" + nonce + challenge));
    assert.equal(
      (await exchange(await sign("test", "client" + nonce + challenge))).kind,
      "welcome",
    );
    assert.equal(
      (await exchange(JSON.stringify({ kind: "save", row }))).kind,
      "ack",
    );
    ws.close();
    await once(ws, "close");
  }
  assert.equal(db.read(row.session).length, 1);
});
test("stable caption ID across DOM replacement and genuine repetition", async () => {
  const { window: w } = new JSDOM(
    '<section data-caption-region><p data-caption-id="1"><span data-caption-text>Hello</span></p></section>',
  );
  globalThis.MutationObserver = w.MutationObserver;
  const rows: any[] = [];
  const close = observe(
    w.document,
    new Engine(uuid(), (r) => rows.push(r)),
    () => {},
  );
  w.document.querySelector("p")!.outerHTML =
    '<p data-caption-id="1"><span data-caption-text>Hello there</span></p>';
  await tick();
  assert.equal(rows[1].id, rows[0].id);
  w.document.querySelector("p")!.setAttribute("data-caption-id", "2");
  await tick();
  close();
  assert.notEqual(rows[3].id, rows[1].id);
  assert.equal(rows[2].final, true);
});
import { best, candidates } from "../apps/chrome-extension/targets";
test("prefer focused saved chat, otherwise newest access, ignore home", () => {
  const tabs = [
    {
      id: 1,
      windowId: 1,
      active: true,
      lastAccessed: 1,
      url: "https://chatgpt.com/c/older",
    },
    {
      id: 2,
      windowId: 2,
      active: true,
      lastAccessed: 10,
      url: "https://chatgpt.com/c/newer",
    },
    {
      id: 3,
      windowId: 3,
      active: true,
      lastAccessed: 20,
      url: "https://chatgpt.com/",
    },
  ] as chrome.tabs.Tab[];
  assert.equal(best(candidates(tabs, 1))?.tab, 1);
  assert.equal(best(candidates(tabs, 3))?.tab, 2);
  assert.equal(best(candidates(tabs.slice(1)))?.tab, 2);
});
test("ambiguous destinations require a choice", () => {
  const tabs = ["a", "b"].map((name, id) => ({
    id,
    url: "https://chatgpt.com/c/" + name,
    windowId: 2,
    active: false,
  })) as chrome.tabs.Tab[];
  assert.equal(best(candidates(tabs)), undefined);
  assert.equal(best([]), undefined);
});
