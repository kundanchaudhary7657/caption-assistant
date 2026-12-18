import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { observeSubmission } from "../apps/chrome-extension/content/answer-observer";
import {
  AnswerStream,
  TemporaryWriteError,
} from "../packages/transcript-engine/answer";
import { buildSync } from "esbuild";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const tick = () => new Promise<void>((r) => setImmediate(r));
const snap = (id: string, seq: number, text: string) => ({
  id,
  response: id,
  seq,
  text,
});
test("virtualized repeated question needs a new accepted prompt id, survives remount", (t) => {
  const w = new JSDOM("").window;
  t.after(() => w.close());
  const show = (key: string) =>
    (w.document.body.innerHTML =
      '<div data-accepted-prompt-id="' +
      key +
      '"><div data-user-message-bubble><div>test</div><span>Show more</span></div></div><div data-chatgpt-assistant-response>answer</div>');
  show("old");
  const out: string[] = [];
  const capture = observeSubmission(
    w.document,
    "q",
    "test",
    () => true,
    (s) => out.push(s.text),
  );
  show("old");
  assert.equal(capture.verified(), false);
  show("new");
  assert.equal(capture.verified(), true);
  assert.deepEqual(out, ["answer"]);
  capture.stop();
});
test("recoverable failure retries the last snapshot even with no further mutations", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let count = 0;
  const s = new AnswerStream(
    async () => {
      if (!count++) throw new TemporaryWriteError();
    },
    () => {},
  );
  s.accept(snap("a", 1, "text"));
  await tick();
  assert.equal(s.lastSuccessfullyWrittenText, "");
  t.mock.timers.tick(15001);
  await tick();
  assert.equal(s.lastSuccessfullyWrittenText, "text");
  assert.equal(count, 2);
});
test("30 minutes, 30 sessions, superseded command, late acknowledgements and restart", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1e12 });
  const dir = mkdtempSync(join(tmpdir(), "caption-test-"));
  const commands: { line: string; child: any }[] = [];
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill() {},
    });
    child.stdin.on("data", (data) =>
      commands.push({ line: data.toString().trim(), child }),
    );
    return child;
  };
  const code = buildSync({
    entryPoints: ["apps/desktop/electron/answer-writer.ts"],
    bundle: true,
    platform: "node",
    external: ["electron"],
    write: false,
  }).outputFiles[0].text;
  const module = { exports: {} as any };
  new Function("module", "require", "__dirname", code)(
    module,
    (name: string) =>
      name === "electron"
        ? { app: { getPath: () => dir } }
        : name === "node:child_process"
          ? { spawn }
          : require(name),
    dir,
  );
  const create = () => new module.exports.SwiftBridge(assert.fail);
  let writer = create();
  writer.begin("old");
  writer.receive(snap("old", 1, "obsolete"));
  await tick();
  const old = commands.shift()!;
  const started = Date.now();
  let document = "";
  for (let i = 1; i <= 30; i++) {
    const id = "session" + i;
    writer.begin(id);
    let answer = "";
    for (let seq = 1; seq <= 60; seq++) {
      answer += seq === 1 ? "Answer " + i : " word";
      writer.receive(snap(id, seq, answer));
      await tick();
      const cmd = commands.shift()!;
      const [request, offset, removed, b64, , tag] = cmd.line.split("|");
      assert.equal(request, id);
      assert.equal(+removed, 0);
      if (seq === 1) {
        assert.equal(+offset, 0);
        document = "";
      }
      assert.equal(+offset, document.length);
      document += Buffer.from(b64, "base64").toString();
      assert.equal(document, answer);
      const stale = old.line.split("|")[5] + "|OK\n";
      old.child.stdout.write(stale);
      cmd.child.stdout.write(stale);
      await tick();
      assert.equal(writer.health().lastConfirmedSeq, seq - 1);
      cmd.child.stdout.write(tag + "|OK\n");
      await tick();
      assert.equal(writer.health().lastConfirmedSeq, seq);
      t.mock.timers.tick(1000);
    }
  }
  assert.equal(Date.now() - started, 1800000);
  writer.close();
  writer = create();
  assert.equal(writer.health().lastConfirmedSeq, 60);
  writer.receive(snap("session30", 60, document));
  await tick();
  assert.equal(commands.length, 0);
  writer.receive(snap("session30", 61, document + " continued"));
  await tick();
  assert.equal(commands[0].line.split("|")[4], "resume");
  writer.close();
});
