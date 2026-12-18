import { trace, answerDiagnostics } from "./trace";
import { createServer } from "node:http";
import {
  port as defaultPort,
  address,
  delayFor,
  debug,
} from "../../../packages/shared/connection";
import { WebSocketServer, WebSocket } from "ws";
import { inbound, sign } from "../../../packages/shared/protocol";
import type { History } from "./database";
export function listen(
  key: string,
  db: History,
  notify: (data: object) => void,
  port = defaultPort,
  writer?: {
    begin(id: string, recovery?: { tab: number; proof: string }): void;
    health?(): object;
    resumeInfo?(): object | undefined;
    receive(
      s: import("../../../packages/transcript-engine/answer").Snapshot,
    ): void;
  },
) {
  let attempt = 0,
    retry: ReturnType<typeof setTimeout> | undefined,
    stopped = false;
  let received = 0,
    forwarded = 0,
    authFailures = 0,
    authSuccesses = 0,
    lastCaptionAt: number | null = null,
    lastStatusAt: number | null = null;
  let version: string | null = null,
    meetTabs: number | null = null,
    scripts: number | null = null,
    bindError: string | null = null;
  let observer = "unknown",
    observerAt = 0,
    observerSession = "",
    snapshotAt = 0,
    workerSeq = 0;
  const http = createServer((req, res) => {
    if (
      req.method !== "GET" ||
      req.url !== "/health" ||
      req.headers.origin ||
      req.headers.host !==
        address + ":" + (http.address() as import("net").AddressInfo).port
    ) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(
      JSON.stringify({
        service: "caption-assistant",
        address,
        port: (http.address() as import("net").AddressInfo).port,
        listening: http.listening,
        authenticated: client?.readyState === WebSocket.OPEN,
        extensionVersion: version,
        authFailures,
        authSuccesses,
        meetTabs,
        scripts,
        activeSessions: active.length,
        received,
        forwarded,
        lastCaptionAt,
        lastStatusAt,
        answer: {
          ...writer?.health?.(),
          observer,
          observerSession,
          observerAt,
          snapshotAt,
          workerSeq,
        },
        answerTrace: answerDiagnostics(),
      }),
    );
  });
  const server = new WebSocketServer({
    server: http,
    maxPayload: 3200000,
    verifyClient: (info: { origin: string }) =>
      info.origin === "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa",
  });
  let client: WebSocket | undefined,
    active: string[] = [];
  let pending: { id: string; resolve: (error: string) => void } | undefined;
  function bind() {
    debug("receiver starting", address + ":" + port);
    http.listen(port, address);
  }
  server.on("listening", () => {
    bindError = null;
    attempt = 0;
    debug("receiver listening", address + ":" + port);
    notify({ listening: true, bindError });
  });
  server.on("error", (err: NodeJS.ErrnoException) => {
    bindError = err.code ?? "UNKNOWN";
    debug("receiver bind failure", bindError);
    notify({
      listening: false,
      bindError,
      error: "Receiver offline: " + bindError,
    });
    if (!stopped && !http.listening) {
      clearTimeout(retry);
      retry = setTimeout(bind, delayFor(attempt++));
    }
  });
  const watchdog = setInterval(() => {
    if (client && lastStatusAt && Date.now() - lastStatusAt > 60000)
      client.terminate();
  }, 15000);
  watchdog.unref();
  server.on("close", () => {
    stopped = true;
    clearTimeout(retry);
    clearInterval(watchdog);
    http.close();
  });
  bind();
  server.on("connection", (ws) => {
    const challenge = crypto.randomUUID();
    let nonce = "",
      verified = false;
    const timeout = setTimeout(() => {
      if (!verified) ws.terminate();
    }, 5000);
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(timeout);
      if (!verified) {
        authFailures++;
        debug("authentication failed");
      }
      if (client === ws) {
        client = undefined;
        version = null;
        meetTabs = null;
        scripts = null;
        lastStatusAt = null;
        active = [];
        notify({ connected: false, active });
        pending?.resolve("Disconnected");
      }
    });
    ws.on("message", async (raw) => {
      try {
        const data = raw.toString();
        if (!nonce) {
          if (!/^[a-f0-9-]{36}$/.test(data)) return ws.close();
          nonce = data;
          ws.send(
            JSON.stringify({
              challenge,
              proof: await sign(key, "host" + nonce + challenge),
            }),
          );
          return;
        }
        if (!verified) {
          if (data !== (await sign(key, "client" + nonce + challenge)))
            return ws.close();
          if (ws.readyState !== WebSocket.OPEN) return;
          if (client && client !== ws) {
            pending?.resolve("Disconnected");
            client.close();
            active = [];
          }
          authSuccesses++;
          lastStatusAt = Date.now();
          debug("extension authenticated");
          client = ws;
          verified = true;
          ws.send(
            JSON.stringify({
              kind: "welcome",
              resume: writer?.resumeInfo?.(),
              confirm: await sign(key, "ready" + nonce),
            }),
          );
          notify({ connected: true });
          return;
        }
        if (client !== ws) return;
        const m = inbound.parse(JSON.parse(data));
        if (m.kind === "trace") {
          if (m.stage === "dom.armed" || !observerSession) {
            observerSession = m.id;
            snapshotAt = workerSeq = 0;
          }
          if (m.id === observerSession || !observerSession) {
            if (m.stage.startsWith("dom.")) {
              observer = m.stage;
              observerAt = Date.now();
            }
            if (m.stage === "dom.snapshot") snapshotAt = Date.now();
            if (m.stage === "worker.forwarded") workerSeq = m.value ?? 0;
          }
          trace(m.stage, m.value);
          return;
        }
        if (m.kind === "answer") {
          trace("electron.received", m.text.length);
          writer?.receive(m);
        } else if (m.kind === "save") {
          try {
            received++;
            lastCaptionAt = Date.now();
            debug("caption received", received);
            if (db.save(m.row)) {
              notify({ row: m.row });
              forwarded++;
              debug("caption forwarded", forwarded);
            }
          } catch {
            notify({ error: "SQLite write failed · retrying" });
            ws.close();
            return;
          }
          ws.send(
            JSON.stringify({
              kind: "ack",
              key: "q:" + m.row.id + ":" + m.row.rev,
            }),
          );
        } else if (m.kind === "status") {
          version = m.version ?? "legacy";
          meetTabs = m.meetTabs ?? null;
          scripts = m.scripts ?? null;
          lastStatusAt = Date.now();
          active = m.sessions;
          notify({ active });
        } else if (m.id === pending?.id) {
          if (m.kind === "result")
            trace(m.sent ? "electron.verified" : "electron.unconfirmed");
          if (m.kind === "result" && m.sent === true)
            writer?.begin(m.id, m.recovery);
          if (m.kind === "sending") notify({ progress: "Sending question..." });
          else
            pending.resolve(
              m.sent === true
                ? m.generating
                  ? "generating"
                  : "sent"
                : m.error || "Submission unconfirmed. Check chat",
            );
        }
      } catch {
        ws.close();
      }
    });
  });
  return {
    server,
    state: () => ({
      listening: http.listening,
      bindError,
      connected: client?.readyState === WebSocket.OPEN,
      active,
    }),
    deliver(message: string) {
      if (!client || pending) return Promise.resolve("Connection unavailable");
      const id = crypto.randomUUID();
      trace("electron.send");
      return new Promise<string>((resolve) => {
        const timer = setTimeout(
          () => pending?.resolve("Submission unconfirmed. Check chat"),
          80000,
        );
        pending = {
          id,
          resolve: (error) => {
            clearTimeout(timer);
            pending = undefined;
            resolve(error);
          },
        };
        client!.send(JSON.stringify({ kind: "send", id, message }));
      });
    },
  };
}
