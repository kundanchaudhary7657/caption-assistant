import { trace } from "./trace";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { app } from "electron";
import {
  AnswerStream,
  type Patch,
  type Snapshot,
} from "../../../packages/transcript-engine/answer";
export class SwiftBridge {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: (error?: string) => void;
  private queue = Promise.resolve();
  private stream?: AnswerStream;
  private request = "";
  constructor(private report: (message: string) => void) {}
  begin(id: string) {
    trace("sync.started");
    this.request = id;
    this.start();
    this.stream = new AnswerStream((p) => {
      this.queue = this.queue.catch(() => {}).then(() => this.patch(p));
      return this.queue;
    }, this.report);
  }
  receive(s: Snapshot) {
    if (s.id === this.request) {
      trace("sync.accept", s.seq);
      this.stream?.accept(s);
    } else trace("sync.unmatched", s.seq);
  }
  close() {
    this.child?.stdin.end();
  }
  private start() {
    if (!this.child) {
      const exe = join(
        app.isPackaged ? process.resourcesPath : join(__dirname, ".."),
        "AnswerWriter.exe",
      );
      const child = (this.child = spawn(
        exe,
        [join(app.getPath("userData"), "answer.checkpoint")],
        {
          windowsHide: true,
          stdio: "pipe",
        },
      ));
      const stop = () => {
        if (child === this.child) {
          this.child = undefined;
          this.pending?.("Windows editor helper stopped");
        }
      };
      createInterface({ input: child.stderr }).on("line", (line) => {
        if (/^helper\.[a-z_]+$/.test(line)) trace(line);
      });
      child.on("error", stop);
      child.on("exit", stop);
      child.stdin.on("error", stop);
      createInterface({ input: child.stdout }).on("line", (line) => {
        if (child === this.child)
          this.pending?.(
            line === "OK"
              ? undefined
              : line.replace(/^ERROR /, "").slice(0, 130),
          );
      });
    }
    return this.child;
  }
  private patch(p: Patch): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.start();
      const timer = setTimeout(
        () => this.pending?.("Answer Document timed out"),
        14000 + Math.min(180000, p.addition.length * 10),
      );
      this.pending = (error) => {
        trace(error ? "sync.failed" : "sync.confirmed", p.addition.length);
        clearTimeout(timer);
        this.pending = undefined;
        if (error) {
          if (/focus/i.test(error)) trace("helper.focus_blocked");
          else if (/not confirmed/i.test(error))
            trace("helper.readback_failed");
          else if (/outside sync/i.test(error)) trace("helper.external_change");
          else if (/selection/i.test(error)) trace("helper.selection_failed");
          child.kill();
          this.child = undefined;
          reject(new Error(error));
        } else resolve();
      };
      trace(p.removed ? "sync.correct" : "sync.append", p.addition.length);
      child.stdin.write(
        [
          p.response,
          p.offset,
          p.removed,
          Buffer.from(p.addition).toString("base64"),
        ].join("|") + "\n",
      );
    });
  }
}
