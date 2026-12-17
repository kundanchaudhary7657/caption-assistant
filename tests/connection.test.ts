import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import WebSocket from "ws";
import { listen } from "../apps/desktop/electron/websocket-server";
import { History } from "../apps/desktop/electron/database";
import { delayFor } from "../packages/shared/connection";
import { JSDOM } from "jsdom";
import { observe } from "../apps/chrome-extension/content/meet-capture";
import { Engine } from "../packages/transcript-engine/incremental";
test("bounded exponential retry", () => {
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5, 6, 99].map(delayFor),
    [500, 1000, 2000, 4000, 8000, 10000, 10000, 10000],
  );
});
test(
  "temporary port collision retries, health and wrong-key rejection",
  { timeout: 5500 },
  async (t) => {
    const first = createServer().listen(0, "127.0.0.1");
    await once(first, "listening");
    const port = first.address().port;
    const db = new History(":memory:");
    const bridge = listen("test-only", db, () => {}, port);
    t.after(() => {
      bridge.server.close();
      db.db.close();
    });
    const [err] = await once(bridge.server, "error");
    assert.equal(err.code, "EADDRINUSE");
    assert.equal(bridge.state().listening, false);
    first.close();
    await once(bridge.server, "listening");
    const url = "http://127.0.0.1:" + port + "/health";
    const state = async () => await (await fetch(url)).json();
    assert.equal((await state()).listening, true);
    assert.equal(
      (await fetch(url, { headers: { origin: "https://example.org" } })).status,
      404,
    );
    const ws = new WebSocket("ws://127.0.0.1:" + port, {
      origin: "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa",
    });
    await once(ws, "open");
    ws.send(crypto.randomUUID());
    await once(ws, "message");
    ws.send("wrong proof");
    await once(ws, "close");
    const result = await state();
    assert.equal(result.authenticated, false);
    assert.equal(result.authFailures, 1);
    assert.equal(result.received, 0);
  },
);
test("caption row with changed text class, nested edits and unrelated chat", async () => {
  const { window: w } = new JSDOM(
    '<section role="region" aria-label="Captions"><div class="nMcdL"><div><span class="NWpY1d">Test</span></div><div class="newClass"><span>Hello, hello.</span></div></div></section><div role="log">never capture</div>',
  );
  globalThis.MutationObserver = w.MutationObserver;
  const rows: any[] = [];
  const end = observe(
    w.document,
    new Engine(crypto.randomUUID(), (r) => rows.push(r)),
    () => {},
  );
  w.document.querySelector(".newClass span")!.textContent =
    "Hello, hello. Hello!";
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(
    rows.map((r) => r.text),
    ["Hello, hello.", "Hello, hello. Hello!"],
  );
  assert.equal(rows[0].id, rows[1].id);
  end();
});
