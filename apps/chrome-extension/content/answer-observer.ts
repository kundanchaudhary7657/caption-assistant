import type { Snapshot } from "../../../packages/transcript-engine/answer";
const users =
  '[data-message-author-role="user"],[data-testid="user-message"],[data-turn="user"],[data-author="user"],[data-user-message-bubble]';
const assistants =
  '[data-message-author-role="assistant"],[data-turn="assistant"],[data-testid="assistant-message"],[data-author="assistant"],[data-chatgpt-assistant-response]';
const body =
  '.markdown,[data-message-content],[data-testid="message-content"],.prose';
const ignored =
  'button,svg,script,style,nav,footer,[aria-hidden="true"],[hidden],[role="toolbar"],[data-testid*="thinking"],[data-testid*="reasoning"],[data-testid*="actions"],[data-testid*="citation"]';
const normalize = (s: string) =>
  s.replace(/[\s\u200b\u200c\u200d\ufeff]+/g, "");
// ChatGPT can keep a second composer behind a hidden layout container.
export function rendered(el: HTMLElement) {
  const doc = el.ownerDocument;
  if (!el.isConnected) return false;
  if (doc.documentElement.getClientRects().length) {
    const box = el.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) return true;
    if (doc.defaultView!.getComputedStyle(el).display !== "contents")
      return false;
  }
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (doc.defaultView!.getComputedStyle(node).display === "none")
      return false;
  }
  return true;
}
export function userNodes(doc: Document) {
  return Array.from(doc.querySelectorAll<HTMLElement>(users)).filter(
    (n) => !n.querySelector(users) && rendered(n),
  );
}
export function turnTexts(n: HTMLElement) {
  const content = n.cloneNode(true) as HTMLElement;
  content.querySelectorAll(ignored).forEach((el) => el.remove());
  return [
    content,
    ...(Array.from(content.children).filter(
      (el) => el.tagName === "DIV" || el.tagName === "P",
    ) as HTMLElement[]),
    n,
    ...Array.from(
      n.querySelectorAll<HTMLElement>(
        '.whitespace-pre-wrap,[data-message-content],[dir="auto"]',
      ),
    ),
  ]
    .flatMap((el) => [el.innerText, el.textContent])
    .filter((s): s is string => !!s);
}
function turnKey(n?: HTMLElement) {
  return (
    n
      ?.closest("[data-accepted-prompt-id]")
      ?.getAttribute("data-accepted-prompt-id") ||
    n?.closest("[data-message-id]")?.getAttribute("data-message-id") ||
    ""
  );
}
function matches(n: HTMLElement, prompt: string) {
  return turnTexts(n).some((s) => normalize(s) === prompt);
}
function blockText(el: HTMLElement): string {
  if (el.tagName === "BR") return "\n";
  if (el.tagName === "PRE") return el.textContent ?? "";
  let result = "",
    prev = false;
  for (const child of Array.from(el.childNodes)) {
    const element = child.nodeType === 1 ? (child as HTMLElement) : null;
    if (element?.matches(ignored)) continue;
    const paragraph = !!element?.matches(
      "p,h1,h2,h3,h4,h5,h6,pre,blockquote,div,li,ol,ul",
    );
    const part = element ? blockText(element) : (child.textContent ?? "");
    if (!part || (paragraph && !part.trim()) || (prev && !part.trim()))
      continue;
    if (
      (paragraph || prev) &&
      result &&
      !result.endsWith("\n") &&
      !part.startsWith("\n")
    )
      result += "\n";
    if (part === "\n" && result.endsWith("\n")) continue;
    result += part;
    prev = paragraph;
  }
  return result;
}
type Trace = (stage: string, value?: number) => void;
export function observeSubmission(
  doc: Document,
  id: string,
  question: string,
  valid: () => boolean,
  publish: (s: Snapshot) => void,
  trace: Trace = () => {},
  initial?: HTMLElement,
  onStop?: () => void,
) {
  const w = doc.defaultView!,
    prompt = normalize(question);
  const previous = initial
    ? []
    : userNodes(doc).filter((n) => matches(n, prompt));
  const keys = new Set(userNodes(doc).map(turnKey).filter(Boolean));
  let anchorKey = turnKey(initial),
    mismatch = false;
  let lastCount = -1;
  let anchor = initial,
    latest = "",
    seq = 0,
    stable = "",
    timer = 0,
    stopped = false,
    seen = false,
    legacyMiss = false;
  let lastKey = "",
    wasBusy = false,
    observed = false;
  const observer = new w.MutationObserver(() => {
    if (!observed) {
      observed = true;
      trace("dom.mutation");
    }
    schedule();
  });
  // Stop on a new turn or navigation. No fixed time limit for a streaming reply.
  function stop() {
    if (stopped) return;
    stopped = true;
    w.clearInterval(watchdog);
    onStop?.();
    observer.disconnect();
    w.clearTimeout(timer);
  }
  function schedule() {
    if (!timer && !stopped) timer = w.setTimeout(sample, 100);
  }
  function sample() {
    w.clearTimeout(timer);
    timer = 0;
    if (stopped) return;
    if (!valid()) {
      trace("dom.navigation");
      return stop();
    }
    const current = userNodes(doc);
    if (current.length !== lastCount) {
      lastCount = current.length;
      trace("dom.user_count", lastCount);
    }
    const user = current.at(-1);
    if (!user) return;
    if (!anchor) {
      const key = turnKey(user);
      if (!matches(user, prompt)) {
        if (!mismatch) {
          trace("dom.match_pending", user.textContent?.length);
          mismatch = true;
        }
        return;
      }
      if (key && keys.has(key)) return;
      if (
        !key &&
        (previous.includes(user) ||
          (previous.length &&
            current.filter((n) => matches(n, prompt)).length <=
              previous.length))
      )
        return;
      anchorKey = key;
      anchor = user;
      trace("dom.question");
    } else if (user !== anchor || (anchorKey && turnKey(user) !== anchorKey)) {
      if (
        (anchorKey && turnKey(user) && turnKey(user) !== anchorKey) ||
        (anchor.isConnected && (!anchorKey || turnKey(user) !== anchorKey))
      ) {
        trace("dom.next_turn");
        return stop();
      }
      if (!matches(user, prompt)) return; // A virtualized transcript can temporarily show an older turn.
      trace("dom.question_remounted");
      anchor = user;
    }
    if (!matches(user, prompt)) return;
    const busy = !!doc.querySelector(
      '[data-testid="stop-button"],[aria-label*="Stop generating" i],[aria-label="Stop streaming" i],.result-streaming,[data-is-streaming="true"]',
    );
    if (busy !== wasBusy) {
      trace(busy ? "dom.generating" : "dom.finished");
      wasBusy = busy;
    }
    const following = Array.from(
      doc.querySelectorAll<HTMLElement>(assistants),
    ).filter(
      (n) =>
        !!(user.compareDocumentPosition(n) & 4) &&
        !n.closest(ignored) &&
        rendered(n),
    );
    let node = following.at(-1);
    if (!node) {
      const turn = user.closest(
        'article,[data-testid^="conversation-turn-"],[data-turn-id]',
      );
      const next = turn?.nextElementSibling;
      if (
        next instanceof w.HTMLElement &&
        next.matches(
          'article,[data-testid^="conversation-turn-"],[data-turn-id]',
        ) &&
        !next.querySelector(users) &&
        next.querySelector(body)
      )
        node = next;
    }
    if (!node) return;
    const key =
      node.querySelector<HTMLElement>("[data-dil-message-id]")?.dataset
        .dilMessageId ||
      node.closest<HTMLElement>("[data-message-id]")?.dataset.messageId ||
      node.closest<HTMLElement>("[data-turn-id]")?.dataset.turnId ||
      "";
    if (!seen) {
      trace("dom.assistant");
      seen = true;
    }
    const content = node.querySelector("[data-dil-response]")
      ? "[data-dil-response]"
      : node.querySelector("[data-response-body]")
        ? "[data-response-body]"
        : body;
    const roots = Array.from(
      node.querySelectorAll<HTMLElement>(content),
    ).filter((n) => !n.closest(ignored));
    const blocks = roots.filter(
      (n) => !roots.some((other) => other !== n && other.contains(n)),
    );
    const direct =
      node.matches(body) ||
      node.childElementCount === 0 ||
      node.querySelector('p,pre,li,[dir="auto"]');
    const raw = blocks.length
      ? blocks
          .map(blockText)
          .filter((s) => s.trim())
          .join("\n")
      : direct
        ? blockText(node)
        : "";
    const text = raw
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "    ")
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");
    if (!text.trim() || text === latest) return;
    if (
      !legacyMiss &&
      (!node.matches('[data-message-author-role="assistant"]') ||
        (!node.querySelector(".markdown,[data-message-content]") &&
          node.childElementCount > 0))
    ) {
      legacyMiss = true;
      trace("dom.alternate_markup");
    }
    if (key && lastKey && key !== lastKey) trace("dom.response_id_changed");
    if (key) lastKey = key;
    if (!stable) stable = key || id;
    latest = text;
    trace("dom.snapshot", text.length);
    publish({ id, response: stable, seq: ++seq, text });
  }
  const watchdog = w.setInterval(() => {
    sample();
    if (!stopped) trace(anchor ? "dom.watching" : "dom.waiting", seq);
  }, 10000);
  observer.observe(doc, {
    subtree: true,
    characterData: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "data-user-message-bubble",
      "data-chatgpt-assistant-response",
      "data-response-body",
      "data-dil-response",
      "data-dil-message-id",
      "data-message-id",
      "data-turn",
      "data-message-author-role",
      "data-is-streaming",
      "data-testid",
      "class",
    ],
  });
  trace("dom.armed");
  if (initial) sample();
  return {
    stop,
    verified: () => {
      if (!anchor && !stopped) sample();
      return !!anchor;
    },
  };
}
export function followAnswer(
  anchor: HTMLElement,
  id: string,
  valid: () => boolean,
  publish: (s: Snapshot) => void,
) {
  return observeSubmission(
    anchor.ownerDocument,
    id,
    anchor.textContent ?? "",
    valid,
    publish,
    undefined,
    anchor,
  ).stop;
}
