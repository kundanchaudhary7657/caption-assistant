import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { trace } from "./trace";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { app, dialog } from "electron";
import {
  AnswerStream,
  TemporaryWriteError,
  type Patch,
  type Snapshot,
} from "../../../packages/transcript-engine/answer";
export class SwiftBridge {
  private child?: ChildProcessWithoutNullStreams;
  private pending?: (error?: string) => void;
  private command = "";
  private previousFailure = "";
  private failure = "";
  private attempts = 0;
  private success = 0;
  private receivedAt = 0;
  health() {
    return {
      sessionId: this.request || null,
      lastSnapshotAt: this.receivedAt || null,
      lastReceivedSeq: this.stream?.latest?.seq ?? this.confirmed,
      lastConfirmedSeq: this.confirmed,
      queue: this.stream?.paused
        ? "blocked"
        : this.pending
          ? "writing"
          : this.stream?.busy
            ? "retrying"
            : "idle",
      helper: this.child ? "running" : "stopped",
      editor: this.failure
        ? "unverified"
        : this.success
          ? "last-write-confirmed"
          : "unknown",
      lastFailure: this.previousFailure || null,
      recoveryAttempts: this.attempts,
      msSinceSuccess: this.success ? Date.now() - this.success : null,
    };
  }
  private queue = Promise.resolve();
  private stream?: AnswerStream;
  private request = "";
  private readonly progress = join(
    app.getPath("userData"),
    "answer-progress.json",
  );
  private recovery?: { tab: number; proof: string };
  private prefix?: { length: number; hash: string };
  private confirmedAt = 0;
  private confirmed = 0;
  resumeInfo() {
    if (!this.recovery || Date.now() - this.confirmedAt > 2 * 3600_000) return;
    return {
      ...this.recovery,
      prefix: this.prefix,
      id: this.request,
      seq: Math.max(this.confirmed, this.stream?.latest?.seq ?? 0),
    };
  }
  private restored = false;
  constructor(private report: (message: string) => void) {
    try {
      const saved = JSON.parse(readFileSync(this.progress, "utf8"));
      if (
        typeof saved.id === "string" &&
        Number.isSafeInteger(saved.seq) &&
        Date.now() - saved.at < 2 * 3600_000
      ) {
        this.recovery = saved.recovery;
        this.prefix = saved.prefix;
        this.confirmedAt = saved.at;
        this.success = saved.success ?? (saved.seq ? saved.at : 0);
        this.request = saved.id;
        this.confirmed = saved.seq;
        this.restored = true;
      }
    } catch {}
  }
  private save(id: string, seq: number, text = "") {
    this.prefix = text
      ? {
          length: text.length,
          hash: createHash("sha256").update(text).digest("hex"),
        }
      : undefined;
    this.confirmed = seq;
    this.confirmedAt = Date.now();
    try {
      writeFileSync(
        this.progress + ".tmp",
        JSON.stringify({
          id,
          seq,
          at: this.confirmedAt,
          success: this.success,
          recovery: this.recovery,
          prefix: this.prefix,
        }),
      );
      renameSync(this.progress + ".tmp", this.progress);
    } catch {
      trace("sync.progress_failed");
    }
  }
  begin(
    id: string,
    recovery?: { tab: number; proof: string },
    resuming = false,
  ) {
    this.stream?.cancel();
    this.pending?.("Superseded");
    this.queue = Promise.resolve();
    this.attempts = this.receivedAt = 0;
    this.failure = "";
    this.recovery = recovery;
    trace(resuming ? "sync.resume" : "sync.started");
    this.request = id;
    if (!resuming) this.save(id, 0);
    // Warm up Windows UI Automation while ChatGPT is starting to generate.
    this.start();
    this.restored = false;
    const stream: AnswerStream = new AnswerStream(
      (p) => {
        const { text, seq } = stream.latest!;
        this.queue = this.queue
          .catch(() => {})
          .then(async () => {
            for (let attempt = 0; this.stream === stream; attempt++) {
              const replay =
                resuming ||
                (!this.child && stream.lastSuccessfullyWrittenText.length > 0);
              try {
                await this.patch(
                  replay
                    ? { response: id, offset: 0, removed: 0, addition: text }
                    : p,
                  replay,
                );
                resuming = false;
                if (this.stream === stream) {
                  this.failure = "";
                  this.success = Date.now();
                  this.save(id, seq, text);
                }
                return;
              } catch (error) {
                if (this.stream !== stream) return;
                const msg = error instanceof Error ? error.message : "";
                resuming =
                  resuming ||
                  stream.lastSuccessfullyWrittenText.length > 0 ||
                  /timed out|not confirmed|helper stopped/i.test(msg);
                const transient =
                  /focus|modifiers|unavailable|helper stopped|expected one answer document|start swiftbridge|UI Automation (ElementNotAvailable|COM|InvalidOperation)|timed out|not confirmed|selection|read-only/i.test(
                    msg,
                  );
                this.failure = transient
                  ? "editor_transient"
                  : /uncertain|outside sync/i.test(msg)
                    ? "region_uncertain"
                    : "write_rejected";
                this.previousFailure = this.failure;
                if (!transient) throw error;
                if (attempt >= 4) throw new TemporaryWriteError(msg);
                this.attempts++;
                trace("sync.retry", attempt + 1);
                await new Promise((resolve) =>
                  setTimeout(resolve, Math.min(4000, 500 * 2 ** attempt)),
                );
              }
            }
          });
        return this.queue;
      },
      (message) => {
        if (this.stream !== stream) return;
        this.report(message);
        if (this.failure === "region_uncertain") {
          void dialog
            .showMessageBox({
              type: "warning",
              title: "SwiftBridge synchronization paused",
              message: "The previous answer could not be verified.",
              detail:
                "Restore the exact previous answer in Answer Document, or save your notes elsewhere and empty the editor yourself. Retry only after checking the document. Unverified text will never be replaced.",
              buttons: ["Cancel", "Retry verified edit"],
              cancelId: 0,
              defaultId: 0,
            })
            .then(({ response }) => {
              if (response === 1 && this.stream === stream && stream.latest) {
                const latest = stream.latest;
                this.begin(id, this.recovery, true);
                this.receive(latest);
              }
            });
        }
      },
    );
    this.stream = stream;
  }
  receive(s: Snapshot) {
    if (s.id !== this.request) {
      trace("sync.unmatched", s.seq);
      return;
    }
    if (s.seq <= this.confirmed) {
      trace("sync.stale", s.seq);
      return;
    }
    if (this.stream?.paused) {
      this.stream.latest =
        s.seq > (this.stream.latest?.seq ?? 0) ? s : this.stream.latest;
      trace("sync.blocked", s.seq);
      return;
    }
    if (this.restored) this.begin(s.id, this.recovery, true);
    this.receivedAt = Date.now();
    trace("sync.accept", s.seq);
    this.stream?.accept(s);
  }
  close() {
    this.stream?.cancel();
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
        if (child !== this.child || !line.startsWith(this.command + "|"))
          return;
        line = line.slice(this.command.length + 1);
        this.pending?.(
          line === "OK" ? undefined : line.replace(/^ERROR /, "").slice(0, 130),
        );
      });
    }
    return this.child;
  }
  private patch(p: Patch, replay: boolean): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.start();
      const command = (this.command = randomUUID());
      const timer = setTimeout(
        () => {
          if (this.command === command && child === this.child)
            this.pending?.("Answer Document timed out");
        },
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
          else if (
            /unavailable|start swiftbridge|expected one answer document/i.test(
              error,
            )
          )
            trace("helper.unavailable");
          else if (/timed out/i.test(error)) trace("helper.timeout");
          else if (/UI Automation/i.test(error))
            trace("helper.automation_error");
          else trace("helper.write_error");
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
          replay ? "resume" : "patch",
          command,
        ].join("|") + "\n",
      );
    });
  }
}
