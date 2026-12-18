import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  AnswerStream,
  diff,
  type Patch,
} from "../packages/transcript-engine/answer";
import {
  followAnswer,
  observeSubmission,
} from "../apps/chrome-extension/content/answer-observer";
const delay = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const snapshot = (seq: number, text: string) => ({
  seq,
  text,
  id: "request",
  response: "assistant",
});
test("single word, sentence, spacing, duplicate, stale and long snapshots are append only", async () => {
  const prefix = "Earlier answer.\n\n",
    patches: Patch[] = [];
  let doc = prefix;
  const stream = new AnswerStream(async (p) => {
    patches.push(p);
    assert.equal(p.removed, 0);
    assert.equal(p.offset, doc.length - prefix.length);
    doc += p.addition;
    assert.ok(doc.startsWith(prefix));
  }, assert.fail);
  let s = "";
  const chunks = [
    "I",
    " have around",
    " five years",
    " of experience.",
    "\n\nAnother  paragraph!",
    " long".repeat(25000),
  ];
  for (const [n, chunk] of chunks.entries()) {
    s += chunk;
    stream.accept(snapshot(n + 1, s));
    await delay();
    stream.accept(snapshot(n + 1, s));
    stream.accept(snapshot(n, "out of order"));
  }
  assert.deepEqual(
    patches.map((p) => p.addition),
    chunks,
  );
  assert.equal(doc, prefix + s);
});
test("writes are serial, coalesced and committed only on success, including reconnect replay", async () => {
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r)),
    seen: string[] = [];
  const stream = new AnswerStream(async (p) => {
    seen.push(p.addition);
    await wait;
  }, assert.fail);
  stream.accept(snapshot(1, "one"));
  stream.accept(snapshot(2, "one two"));
  stream.accept(snapshot(4, "one two three"));
  assert.equal(stream.lastSuccessfullyWrittenText, "");
  assert.deepEqual(seen, ["one"]);
  release();
  await delay();
  stream.accept(snapshot(4, "one two three"));
  stream.accept(snapshot(3, "one two"));
  stream.accept({ ...snapshot(5, "wrong"), response: "other" });
  assert.deepEqual(seen, ["one", " two three"]);
  assert.equal(stream.lastSuccessfullyWrittenText, "one two three");
});
test("corrections preserve unchanged prefix and suffix, including surrogate pairs", () => {
  assert.deepEqual(diff("a", "I use SQL daily.", "I use SAP daily."), {
    response: "a",
    offset: 7,
    removed: 2,
    addition: "AP",
  });
  for (const [s, t] of [
    ["a😀z", "a😃z"],
    ["a big car", "a car"],
    ["line\nline", "line\nnew line"],
  ]) {
    const p = diff("id", s, t);
    assert.equal(
      s.slice(0, p.offset) + p.addition + s.slice(p.offset + p.removed),
      t,
    );
  }
});
test("lost focus and unsupported corrections pause without rewriting or retrying", async () => {
  for (const next of ["Test answer.", "Best answer"]) {
    let notice = "",
      count = 0;
    const stream = new AnswerStream(
      async () => {
        if (++count === 2) throw Error("Focus changed");
      },
      (s) => (notice = s),
    );
    stream.accept(snapshot(1, "Test answer"));
    await delay();
    stream.accept(snapshot(2, next));
    await delay();
    stream.accept(snapshot(3, next + " again"));
    await delay();
    assert.equal(stream.lastSuccessfullyWrittenText, "Test answer");
    assert.equal(count, 2);
    assert.match(
      notice,
      next.startsWith("Test") ? /paused/ : /Correction pending/,
    );
  }
});
test("pre-submit observer survives remounted turns and changed response IDs", async (t) => {
  const w = new JSDOM(
    '<article data-turn="user">same prompt</article><article data-turn="assistant">old</article>',
  ).window;
  t.after(() => w.close());
  const doc = w.document,
    out: ReturnType<typeof snapshot>[] = [];
  const stream = observeSubmission(
    doc,
    "request",
    "same prompt",
    () => true,
    (s) => out.push(s),
  );
  assert.equal(stream.verified(), false);
  doc.body.insertAdjacentHTML(
    "beforeend",
    '<article data-turn="user"><h5>You said</h5><div dir="auto">same prompt</div></article><article data-turn="assistant" data-message-id="temporary"><div class="prose"><p>First</p></div></article>',
  );
  assert.ok(stream.verified());
  doc.body.innerHTML = doc.body.innerHTML
    .replace("temporary", "final")
    .replace("First</p>", "First sentence.</p>\n<p><br></p><p>Next</p>");
  await delay(180);
  stream.stop();
  assert.deepEqual(
    out.map((s) => s.text),
    ["First", "First sentence.\nNext"],
  );
  assert.deepEqual(
    out.map((s) => s.response),
    ["temporary", "temporary"],
  );
});
test("pre-submit observer ignores unrelated answers and navigation", async (t) => {
  const w = new JSDOM("").window;
  t.after(() => w.close());
  let valid = true;
  const stream = observeSubmission(
    w.document,
    "request",
    "expected",
    () => valid,
    () => assert.fail(),
  );
  w.document.body.innerHTML =
    '<article data-turn="user">different</article><article data-turn="assistant">ignore</article>';
  assert.equal(stream.verified(), false);
  valid = false;
  w.document.body.firstElementChild!.textContent = "expected";
  await delay(160);
  assert.equal(stream.verified(), false);
});
test("live bubble and DIL layout streams partial spans and excludes controls", async (t) => {
  const w = new JSDOM("").window;
  t.after(() => w.close());
  const out: string[] = [];
  const stream = observeSubmission(
    w.document,
    "request",
    "question",
    () => true,
    (s) => out.push(s.text),
  );
  w.document.body.innerHTML =
    '<div data-user-message-bubble><div>question</div></div><div data-chatgpt-assistant-response><div data-response-body><div data-dil-response data-dil-message-id="reply"><p><span data-d-stream-run>First</span></p></div></div><button>Copy</button></div>';
  assert.ok(stream.verified());
  w.document.querySelector("span")!.append(" sentence.");
  w.document
    .querySelector("[data-dil-response]")!
    .insertAdjacentHTML("beforeend", "<p>Next</p>");
  await delay(180);
  stream.stop();
  assert.deepEqual(out, ["First", "First sentence.\nNext"]);
});
test("long user turns with controls match and editor-incompatible tabs are normalized", async (t) => {
  const w = new JSDOM("").window;
  t.after(() => w.close());
  const q = "question ".repeat(1800);
  const out: string[] = [];
  const observer = observeSubmission(
    w.document,
    "request",
    q,
    () => true,
    (s) => out.push(s.text),
  );
  w.document.body.innerHTML =
    "<div data-user-message-bubble>" +
    q +
    "<button>Show more</button></div><div data-chatgpt-assistant-response><div data-dil-response><pre>A\tB</pre></div></div>";
  assert.equal(observer.verified(), true);
  assert.deepEqual(out, ["A    B"]);
  observer.stop();
});
test("observer follows only the new response and stops at the next user turn", async () => {
  const w = new JSDOM(
    '<div data-message-author-role="assistant">old</div><article data-message-author-role="user">new question</article>',
  ).window;
  const doc = w.document,
    out: any[] = [];
  const stop = followAnswer(
    doc.querySelector("article")!,
    "send",
    () => true,
    (s) => out.push(s),
  );
  doc.body.insertAdjacentHTML(
    "beforeend",
    '<div data-message-author-role="assistant" data-message-id="reply"><div class="markdown">I have</div></div>',
  );
  await delay(170);
  const el = doc.querySelector(".markdown")!;
  el.textContent = "I have around five years.\n\nExample.";
  await delay(170);
  el.textContent = el.textContent;
  await delay(170);
  doc.body.insertAdjacentHTML(
    "beforeend",
    '<div data-message-author-role="user">next</div>',
  );
  el.textContent = "ignore";
  await delay(170);
  stop();
  assert.deepEqual(
    out.map((s) => s.text),
    ["I have", "I have around five years.\n\nExample."],
  );
  assert.equal(out[1].response, "reply");
  w.close();
});
import WebSocket from "ws";
import { once } from "node:events";
import { History } from "../apps/desktop/electron/database";
import { listen } from "../apps/desktop/electron/websocket-server";
import { sign } from "../packages/shared/protocol";
test(
  "authenticated answer resumes after socket reconnect, rejects unrelated sends and replays",
  { timeout: 6000 },
  async (t) => {
    const db = new History(":memory:");
    let stream: AnswerStream | undefined,
      id = "";
    const written: string[] = [];
    const bridge = listen("fixture", db, () => {}, 0, {
      begin(request) {
        id = request;
        stream = new AnswerStream(async (p) => {
          written.push(p.addition);
        }, assert.fail);
      },
      receive(m) {
        if (m.id === id) stream?.accept(m);
      },
    });
    await once(bridge.server, "listening");
    const address = bridge.server.address();
    t.after(() => {
      bridge.server.clients.forEach((c) => c.terminate());
      bridge.server.close();
      db.db.close();
    });
    async function connect() {
      const ws = new WebSocket("ws://127.0.0.1:" + address.port, {
        origin: "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa",
      });
      await once(ws, "open");
      const nonce = crypto.randomUUID();
      ws.send(nonce);
      const { challenge } = JSON.parse(String((await once(ws, "message"))[0]));
      ws.send(await sign("fixture", "client" + nonce + challenge));
      await once(ws, "message");
      return ws;
    }
    let ws = await connect();
    const result = bridge.deliver("question");
    const request = JSON.parse(String((await once(ws, "message"))[0]));
    ws.send(JSON.stringify({ kind: "result", id: request.id, sent: true }));
    assert.equal(await result, "sent");
    const first = {
      kind: "answer",
      id: request.id,
      response: "turn",
      seq: 1,
      text: "I have",
    };
    ws.send(JSON.stringify(first));
    ws.close();
    await once(ws, "close");
    ws = await connect();
    ws.send(JSON.stringify(first));
    ws.send(
      JSON.stringify({
        ...first,
        id: crypto.randomUUID(),
        seq: 3,
        text: "ignore",
      }),
    );
    ws.send(JSON.stringify({ ...first, seq: 2, text: "I have experience." }));
    ws.close();
    await once(ws, "close");
    assert.deepEqual(written, ["I have", " experience."]);
  },
);
