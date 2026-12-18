import {
  observeSubmission,
  userNodes,
  turnTexts,
  rendered,
} from "./answer-observer";
let activeRequest = "";
let disconnectAnswer: (() => void) | undefined;
import { debug } from "../../../packages/shared/connection";
import { send, turnProof } from "../../../packages/shared/protocol";
import { conversation } from "../targets";
export { conversation };
const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const visible = (e: HTMLElement) =>
  !e.closest('[hidden],[aria-hidden="true"],[inert]') &&
  rendered(e) &&
  window.getComputedStyle(e).visibility !== "hidden";
const find = (selector: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<HTMLElement>(selector)).find(visible);
const busy = () =>
  !!find(
    '[data-testid="stop-button"],button[aria-label*="Stop generating" i],button[aria-label="Stop streaming"],button[aria-label="Stop response" i]',
  );
const userTurns = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-message-author-role="user"],[data-testid="user-message"]',
    ),
  );
function activePath() {
  const direct = conversation(location.href);
  if (direct) return direct;
  // An alternate workspace route needs both an existing thread and a selected chat link.
  if (
    !userNodes(document).length ||
    location.origin !== "https://chatgpt.com" ||
    /^\/(share|auth)\//.test(location.pathname)
  )
    return null;
  const paths = new Set(
    Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        'nav a[aria-current="page"],aside a[aria-current="page"],a[data-active="true"][href*="/c/"]',
      ),
    )
      .map((a) => conversation(a.href))
      .filter(Boolean),
  );
  return paths.size === 1 ? [...paths][0] : null;
}
function composer() {
  for (const selector of [
    "#prompt-textarea",
    '[data-testid="composer-text-input"]',
    '[contenteditable="true"].ProseMirror',
    'form [role="textbox"][contenteditable="true"]',
    'form textarea[name="prompt-textarea"]',
  ]) {
    const el = find(selector);
    if (
      el &&
      (el instanceof HTMLTextAreaElement
        ? !el.disabled && !el.readOnly
        : el.isContentEditable || el.getAttribute("contenteditable") === "true")
    )
      return el;
  }
}
function read(el: HTMLElement) {
  if (el instanceof HTMLTextAreaElement) return el.value;
  return (
    el.innerText ?? Array.from(el.childNodes, (n) => n.textContent).join(" ")
  );
}
function attachments(el: HTMLElement) {
  return (
    el.querySelector("img,[contenteditable=false]") ||
    el
      .closest('form,[data-testid="composer"]')
      ?.querySelector(
        '[data-testid*="attachment"],[data-testid="remove-file-button"],[data-testid="file-thumbnail"]',
      )
  );
}
function sendButton(el: HTMLElement) {
  const selector =
    'button[data-testid="send-button"],button#composer-submit-button[type="submit"],button[aria-label="Send prompt" i],button[aria-label="Send message" i],button[aria-label="Send" i]';
  const form = el.closest('form,[data-testid="composer"]');
  const b =
    find(selector, form ?? document) ??
    find('button[data-testid="send-button"]');
  if (
    !b ||
    b.matches(":disabled,[aria-disabled=true]") ||
    /voice|dictat|microphone|stop/i.test(
      [b.title, b.getAttribute("aria-label"), b.dataset.testid].join(" "),
    )
  )
    return;
  return b;
}
function typeMessage(el: HTMLElement, text: string) {
  if (el instanceof HTMLTextAreaElement) {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(el, text);
    el.dispatchEvent(
      new window.InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: text,
      }),
    );
    return;
  }
  const selection = window.getSelection();
  if (!selection) return;
  selection.selectAllChildren(el);
  if (document.execCommand?.("insertText", false, text) || normalize(read(el)))
    return;
  const transfer = new DataTransfer();
  transfer.setData("text/plain", text);
  el.dispatchEvent(
    new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: transfer,
    }),
  );
}
let pending = false,
  last = "";
export async function submit(
  message: string,
  path: string,
  timeout = 8000,
  arm?: () => ReturnType<typeof observeSubmission>,
  record?: (stage: string, value?: number) => void,
) {
  const token = path + "\n" + message;
  if (!path || activePath() !== path) return { error: "Conversation changed" };
  if (pending || last === token) return { error: "Duplicate send blocked" };
  pending = true;
  try {
    if (busy()) return { error: "ChatGPT is generating an answer" };
    let el = composer();
    const until = Date.now() + Math.min(4000, timeout);
    while (!el && Date.now() < until) {
      await delay(80);
      el = composer();
    }
    if (!el) return { error: "ChatGPT composer unavailable" };
    record?.(
      "dom.draft_length",
      (el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? ""))
        .length,
    );
    if (attachments(el)) record?.("dom.attachment");
    if (
      (el instanceof HTMLTextAreaElement ? el.value : el.textContent) ||
      attachments(el)
    )
      return { error: "Unsent draft present" };
    el.focus();
    if (
      !el.isConnected ||
      activePath() !== path ||
      busy() ||
      read(el).trim() ||
      attachments(el)
    )
      return { error: "Conversation or draft changed" };
    debug("composer insertion started");
    typeMessage(el, message);
    record?.("dom.inserted");
    const text = normalize(message);
    const deadline = Date.now() + Math.min(4000, timeout);
    let button: HTMLElement | undefined;
    do {
      await delay(80);
      if (activePath() !== path || !el.isConnected || attachments(el))
        return { error: "Conversation or draft changed" };
      if (busy()) return { error: "ChatGPT is generating an answer" };
      if (normalize(read(el)) === text && (button = sendButton(el))) break;
    } while (Date.now() < deadline);
    if (normalize(read(el)) !== text)
      return { error: "Could not verify inserted text" };
    if (!button) return { error: "Send button unavailable. Check draft" };
    const matches = () =>
      userTurns().filter(
        (n) => normalize(n.innerText ?? n.textContent ?? "") === text,
      );
    const before = matches().length;
    if (
      activePath() !== path ||
      busy() ||
      !visible(el) ||
      composer() !== el ||
      normalize(read(el)) !== text ||
      sendButton(el) !== button
    )
      return { error: "Composer changed before sending" };
    last = token;
    debug("composer verified; submitting");
    const capture = arm?.();
    button.click();
    const end = Date.now() + timeout;
    do {
      await delay(80);
      if (activePath() !== path) break;
      if (capture ? capture.verified() : matches().length > before) {
        record?.(
          matches().length > before
            ? "dom.legacy_verified"
            : "dom.legacy_missed_user",
        );
        debug("new user message verified");

        return { sent: true, generating: busy() };
      }
    } while (Date.now() < end);
    record?.("dom.match_missing");
    capture?.stop();
    return { error: "Submission unconfirmed. Check chat before retrying" };
  } finally {
    pending = false;
  }
}
// An extension update can invalidate an isolated world before Chrome destroys its DOM observers.
function liveContext() {
  try {
    return Boolean(chrome.runtime?.id);
  } catch {
    return false;
  }
}
async function relay(packet: object) {
  if (!liveContext()) {
    disconnectAnswer?.();
    return false;
  }
  try {
    return await chrome.runtime.sendMessage?.(packet);
  } catch (error) {
    if (
      !liveContext() ||
      String(error).includes("Extension context invalidated")
    )
      disconnectAnswer?.();
    else debug("Answer relay failed");
    return false;
  }
}
let relayVersion = 0;
async function forward(packet: {
  kind: string;
  id: string;
  seq: number;
  response: string;
  text: string;
}) {
  const version = ++relayVersion;
  for (
    let i = 0;
    i < 6 &&
    activeRequest === packet.id &&
    version === relayVersion &&
    liveContext();
    i++
  ) {
    if (await relay(packet)) return;
    await delay(Math.min(4000, 200 * 2 ** i));
  }
  if (activeRequest === packet.id && version === relayVersion)
    void relay({
      kind: "trace",
      id: packet.id,
      stage: "dom.relay_rejected",
      value: packet.seq,
    });
}
// Reattach only to the exact verified turn in the original conversation. Never resubmit.
async function resumeAnswer(info: {
  id: string;
  seq: number;
  proof: string;
  prefix?: { length: number; hash: string };
}) {
  if (activeRequest === info.id) return { active: true };
  const path = activePath();
  if (!path || pending || activeRequest) return { active: false };
  for (let i = 0; i < 20; i++) {
    if (activeRequest || pending || activePath() !== path || !liveContext())
      return { active: false };
    const user = userNodes(document).at(-1);
    if (user)
      for (const input of new Set(turnTexts(user))) {
        if ((await turnProof(info.id, path, input)) !== info.proof) continue;
        if (
          activeRequest ||
          pending ||
          !user.isConnected ||
          userNodes(document).at(-1) !== user ||
          activePath() !== path
        )
          return { active: false };
        activeRequest = info.id;
        let checked = !info.prefix;
        let serial = Promise.resolve();
        const capture = observeSubmission(
          document,
          info.id,
          input,
          () =>
            liveContext() && activePath() === path && activeRequest === info.id,
          (s) => {
            serial = serial
              .then(async () => {
                if (!checked && info.prefix) {
                  if (s.text.length < info.prefix.length) return;
                  const digest = await crypto.subtle.digest(
                    "SHA-256",
                    new TextEncoder().encode(
                      s.text.slice(0, info.prefix.length),
                    ),
                  );
                  if (
                    Array.from(new Uint8Array(digest), (n) =>
                      n.toString(16).padStart(2, "0"),
                    ).join("") !== info.prefix.hash
                  )
                    return;
                  checked = true;
                  if (s.text.length === info.prefix.length) return;
                }
                if (activeRequest === info.id)
                  await forward({
                    kind: "answer",
                    ...s,
                    response: info.id,
                    seq: info.seq + s.seq,
                  });
              })
              .catch(() => debug("Resume relay failed"));
          },
          (stage, value = 0) => {
            void relay({ kind: "trace", stage, value, id: info.id });
          },
          user,
          () => {
            if (activeRequest === info.id) activeRequest = "";
          },
        );
        disconnectAnswer = capture.stop;
        return { active: true };
      }
    await delay(250);
  }
  return { active: false };
}
const scope = globalThis as typeof globalThis & {
  captionSenderV133?: typeof chrome.runtime;
};
if (
  typeof chrome !== "undefined" &&
  chrome.runtime?.id &&
  location.origin === "https://chatgpt.com" &&
  scope.captionSenderV133 !== chrome.runtime
) {
  scope.captionSenderV133 = chrome.runtime;
  chrome.runtime.onMessage.addListener((m, _, reply) => {
    if (m.kind === "resume-answer") {
      void resumeAnswer(m)
        .then(reply)
        .catch(() => {
          if (liveContext()) reply({ active: false });
        });
      return true;
    }
    if (m.kind === "probe") {
      reply({ version: 5, path: activePath(), route: location.pathname });
      return;
    }
    if (
      m.kind !== "submit-v2" ||
      !send.safeParse({ ...m, kind: "send" }).success ||
      m.route !== location.pathname ||
      Date.now() > m.expires
    )
      return;
    const log = (stage: string, value = 0) => {
      void relay({ kind: "trace", id: m.id, stage, value });
    };
    submit(
      m.message,
      m.path,
      20000,
      () => {
        disconnectAnswer?.();
        activeRequest = m.id;
        const capture = observeSubmission(
          document,
          m.id,
          m.message,
          () => liveContext() && activePath() === m.path,
          (snapshot) => {
            void forward({ kind: "answer", ...snapshot, response: m.id });
          },
          log,
          undefined,
          () => {
            if (activeRequest === m.id) activeRequest = "";
          },
        );
        disconnectAnswer = capture.stop;
        return capture;
      },
      log,
    )
      .catch(() => ({ error: "Composer interaction failed" }))
      .then((result) => {
        if (liveContext()) reply(result);
      })
      .catch(() => disconnectAnswer?.());
    return true;
  });
}
