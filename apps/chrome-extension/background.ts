import { delayFor, debug } from "../../packages/shared/connection";
let attempts = 0;
const scripts = new Set<number>(),
  meetTabs = new Set<number>();
import { deliver } from "./delivery";
import {
  diagnostic,
  answer,
  caption,
  send,
  sign,
  url,
} from "../../packages/shared/protocol";
let socket: WebSocket | undefined,
  ready = false,
  retry: ReturnType<typeof setTimeout>,
  heartbeat: ReturnType<typeof setInterval>;
const sessions = new Map<number, string>();
const local = chrome.storage.local,
  session = chrome.storage.session;
local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
function write(data: object) {
  if (ready && socket?.readyState === 1) socket.send(JSON.stringify(data));
}
function status() {
  write({
    kind: "status",
    version: chrome.runtime.getManifest?.().version,
    meetTabs: meetTabs.size,
    scripts: scripts.size,
    sessions: [...sessions.values()],
  });
}
function forget(tab: number) {
  sessions.delete(tab);
  scripts.delete(tab);
  meetTabs.delete(tab);
  status();
}
chrome.tabs.onRemoved.addListener(forget);
chrome.tabs.onUpdated.addListener((tab, change) => {
  if (change.status === "loading") forget(tab);
  if (change.status === "complete")
    void chrome.tabs
      .get(tab)
      .then((t) => {
        if (t.url?.startsWith("https://meet.google.com/")) void attach(tab);
        if (t.url?.startsWith("https://chatgpt.com/")) reconnectPage(tab);
      })
      .catch(() => {});
});
let sequence = Promise.resolve();
// A busy composer or an unverified send must not displace a running answer.
type Candidate = {
  id: string;
  tab: number;
  snapshot?: ReturnType<typeof answer.parse>;
};
let candidate: Candidate | undefined;
type Recovery = {
  id: string;
  tab: number;
  proof: string;
  seq: number;
  prefix?: { length: number; hash: string };
};
let resume: Recovery | undefined;
async function resumeTab(info: Recovery) {
  if (candidate || resume !== info) return;
  let tab = await chrome.tabs.get(info.tab).catch(() => undefined);
  // Chrome can allocate a different tab ID after restart. Only try a unique
  // saved conversation. The content script still checks path and full turn proof.
  if (!tab) {
    const candidates = (
      await chrome.tabs.query({ url: "https://chatgpt.com/*" })
    ).filter(
      (t) => t.id !== undefined && !t.discarded && t.url?.includes("/c/"),
    );
    if (candidates.length !== 1 || candidate || resume !== info) return;
    tab = candidates[0];
    info.tab = tab.id!;
  }
  if (!tab.url?.startsWith("https://chatgpt.com/") || tab.discarded) return;
  const { tracking, snapshot } = await session.get<{
    tracking?: { id: string; tab: number };
    snapshot?: { id: string; seq: number };
  }>(["tracking", "snapshot"]);
  if (candidate || resume !== info) return;
  if (tracking?.id !== info.id || tracking.tab !== info.tab)
    await session.set({
      tracking: { id: info.id, tab: info.tab },
      snapshot: snapshot?.id === info.id ? snapshot : null,
    });
  if (candidate || resume !== info) return;
  const seq =
    snapshot?.id === info.id ? Math.max(info.seq, snapshot.seq) : info.seq;
  const ask = () =>
    chrome.tabs.sendMessage(
      info.tab,
      { ...info, seq, kind: "resume-answer" },
      { frameId: 0 },
    );
  let result = await ask().catch(() => null);
  if (!result) {
    await chrome.scripting.executeScript({
      target: { tabId: info.tab },
      files: ["chatgpt-integration.js"],
    });
    if (resume !== info || candidate) return;
    result = await ask();
  }
  write({
    kind: "trace",
    id: info.id,
    stage: result?.active ? "worker.reattached" : "worker.resume_skipped",
    value: seq,
  });
}
function reconnectPage(tab: number) {
  const info = resume;
  if (info && info.tab === tab)
    void resumeTab(info).catch(() => debug("ChatGPT tab recovery unavailable"));
}
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (
    m.kind === "trace" &&
    sender.origin === "https://chatgpt.com" &&
    sender.frameId === 0
  ) {
    const check = diagnostic.safeParse(m);
    if (check.success) write(check.data);
    reply(check.success);
    return;
  }
  if (
    m.kind === "answer" &&
    sender.origin === "https://chatgpt.com" &&
    sender.frameId === 0
  ) {
    const packet = answer.safeParse(m);
    const stage = (stage: string) =>
      write({ kind: "trace", stage, id: m.id, value: m.seq });
    if (packet.success) stage("worker.received");
    if (!packet.success) return;
    let accepted = false;
    sequence = sequence
      .then(async () => {
        if (
          candidate?.id === packet.data.id &&
          candidate.tab === sender.tab?.id
        ) {
          if (!candidate.snapshot || candidate.snapshot.seq < packet.data.seq)
            candidate.snapshot = packet.data;
          accepted = true;
          return;
        }
        const { tracking, snapshot } = await session.get<{
          tracking?: { id: string; tab: number };
          snapshot?: { seq: number; id: string };
        }>(["tracking", "snapshot"]);
        if (
          tracking?.id !== packet.data.id ||
          tracking.tab !== sender.tab?.id ||
          (snapshot?.id === tracking.id && snapshot.seq >= packet.data.seq)
        ) {
          accepted =
            tracking?.id === packet.data.id && tracking.tab === sender.tab?.id;
          stage("worker.ignored");
          return;
        }
        await session.set({ snapshot: packet.data });
        accepted = true;
        write(packet.data);
        stage("worker.forwarded");
      })
      .catch(() => debug("answer relay unavailable"));
    sequence.then(() => reply(accepted));
    return true;
  }
  const tab = sender.tab?.id;
  if (tab === undefined || sender.origin !== "https://meet.google.com") return;
  scripts.add(tab);
  meetTabs.add(tab);
  if (m.kind === "live") {
    if (m.live) sessions.set(tab, m.session);
    else if (sessions.get(tab) === m.session) sessions.delete(tab);
    status();
  }
  if (m.kind === "save") {
    const row = caption.parse(m.row);
    debug("caption received from Meet", row.rev);
    if (!row.final && sessions.get(tab) !== row.session) {
      sessions.set(tab, row.session);
      status();
    }
    local.set({ ["q:" + row.id + ":" + row.rev]: row }).then(() => {
      write({ kind: "save", row });
      debug(ready ? "caption forwarded" : "caption queued", row.rev);
      reply(true);
    });
    return true;
  }
});
async function connect() {
  clearTimeout(retry);
  if (socket && socket.readyState < 2) return;
  ready = false;
  clearInterval(heartbeat);
  await session.set({ connected: false });

  if (socket && socket.readyState < 2) return;
  debug("connection attempt", attempts + 1);
  const ws = (socket = new WebSocket(url)),
    nonce = crypto.randomUUID();
  let key = "";
  const deadline = setTimeout(() => {
    if (!ready) ws.close();
  }, 5000);
  ws.onerror = () => debug("WebSocket connection failed");
  ws.onopen = async () => {
    try {
      const reply = await chrome.runtime.sendNativeMessage(
        "local.captions.assistant",
        { kind: "connect" },
      );
      if (typeof reply?.key !== "string" || reply.key.length !== 44)
        throw Error();
      key = reply.key;
      debug("native host available");
      ws.send(nonce);
    } catch {
      debug("native host authentication unavailable");
      ws.close();
    }
  };
  ws.onclose = () => {
    clearTimeout(deadline);
    if (socket !== ws) return;
    clearInterval(heartbeat);
    ready = false;
    session.set({ connected: false });
    const wait = delayFor(attempts++);
    debug("disconnected; retry ms", wait);
    retry = setTimeout(connect, wait);
  };
  ws.onmessage = async (e) => {
    if (socket !== ws) return;
    try {
      const m = JSON.parse(e.data);
      if (!ready && m.kind !== "welcome") {
        if (m.proof !== (await sign(key, "host" + nonce + m.challenge))) {
          debug("server proof rejected");
          return ws.close();
        }
        ws.send(await sign(key, "client" + nonce + m.challenge));
        return;
      } else if (!ready) {
        if (m.confirm !== (await sign(key, "ready" + nonce))) return ws.close();
        ready = true;
        attempts = 0;
        debug("authentication complete");
        void refreshMeet();
        await session.set({ connected: true });
        const cached = answer.safeParse(
          (await session.get("snapshot")).snapshot,
        );
        if (cached.success) write(cached.data);
        resume = m.resume;
        if (resume) reconnectPage(resume.tab);
        status();
        heartbeat = setInterval(() => {
          status();
          if (resume && !candidate) reconnectPage(resume.tab);
          void refreshMeet();
        }, 18000);
        const keys = (await local.getKeys()).filter((k) => k.startsWith("q:"));
        for (let i = 0; i < keys.length; i += 100) {
          const batch = await local.get(keys.slice(i, i + 100));
          for (const row of Object.values(batch)) write({ kind: "save", row });
        }
      } else if (m.kind === "ack" && /^q:[a-f0-9-]+:\d+$/.test(m.key))
        await local.remove(m.key);
      else if (send.safeParse(m).success) {
        const result = await deliver(m, (tab) => {
          candidate = { id: m.id, tab };
          write({
            kind: "trace",
            id: m.id,
            stage: "worker.selected",
            value: 1,
          });
          write({ kind: "sending", id: m.id });
        });
        const commit = sequence.then(async () => {
          const next = candidate?.id === m.id ? candidate : undefined;
          if (next) candidate = undefined;
          if (result.sent && next) {
            resume = result.recovery
              ? { ...result.recovery, id: m.id, seq: 0 }
              : undefined;
            await session.set({
              tracking: { id: m.id, tab: next.tab },
              snapshot: next.snapshot ?? null,
            });
          }
          write({ kind: "result", id: m.id, ...result });
          if (result.sent && next?.snapshot) write(next.snapshot);
        });
        sequence = commit.catch(() => debug("answer activation failed"));
        await commit;
      }
    } catch {
      ws.close();
    }
  };
}
chrome.runtime.onInstalled?.addListener(connect);
chrome.runtime.onStartup?.addListener(connect);
chrome.alarms.create("wake", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
async function attach(tab: number) {
  meetTabs.add(tab);
  const check = () =>
    chrome.tabs.sendMessage(tab, { kind: "report" }, { frameId: 0 });
  try {
    let response = await check().catch(() => null);
    if (!response?.attached) {
      await chrome.scripting.executeScript({
        target: { tabId: tab },
        files: ["meet-capture.js"],
      });
      response = await check();
    }
    if (!response?.attached) throw Error();
    scripts.add(tab);
  } catch {
    debug("Meet script unavailable");
    scripts.delete(tab);
    sessions.delete(tab);
  }
}
async function refreshMeet() {
  const tabs = await chrome.tabs.query({ url: "https://meet.google.com/*" });
  const open = new Set(tabs.map((t) => t.id));
  for (const tab of meetTabs) if (!open.has(tab)) forget(tab);
  await Promise.all(
    tabs
      .filter((t) => t.id !== undefined && !t.discarded)
      .map((t) => attach(t.id!)),
  );
  status();
}
void refreshMeet();
connect();
