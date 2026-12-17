import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { deliver } from "../apps/chrome-extension/delivery";
import { submit } from "../apps/chrome-extension/content/chatgpt-integration";
const request = { id: crypto.randomUUID(), message: "new question" };
function mock() {
  const tabs: any[] = [];
  const state: any = {};
  let injections = 0,
    sends = 0;
  const api = {
    storage: {
      session: {
        get: async () => state,
        set: async (obj: any) => Object.assign(state, obj),
        remove: async (k: string) => delete state[k],
      },
    },
    windows: {
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {},
    },
    scripting: {
      executeScript: async () => {
        injections++;
      },
    },
    tabs: {
      query: async () => tabs,
      get: async (id: number) => tabs.find((t) => t.id === id),
      update: async () => {},
      sendMessage: async (id: number, m: any) => {
        if (!injections) throw Error("no listener");
        if (m.kind === "probe") {
          const path = new URL(tabs.find((t) => t.id === id).url).pathname;
          return { version: 5, path, route: path };
        }
        sends++;
        return { sent: true };
      },
    },
  };
  Object.assign(globalThis, { chrome: api });
  return { tabs, state, api, stats: () => ({ injections, sends }) };
}
test("missing tab and new-chat home produce specific failures", async () => {
  const { tabs } = mock();
  assert.match((await deliver(request, () => {})).error!, /No ChatGPT tab/);
  tabs.push({ id: 1, url: "https://chatgpt.com/" });
  assert.match(
    (await deliver(request, () => {})).error!,
    /No saved conversation/,
  );
});
test("nested workspace chat, late script injection, remembered tab, duplicate guard", async () => {
  const { tabs, state, stats } = mock();
  tabs.push({
    url: "https://chatgpt.com/workspace/demo/c/abc",
    id: 3,
    windowId: 4,
  });
  assert.equal((await deliver(request, () => {})).sent, true);
  tabs.push({
    url: "https://chatgpt.com/c/different",
    id: 8,
    windowId: 1,
    active: true,
  });
  assert.equal(
    (await deliver(request, () => {})).error,
    "Duplicate send blocked",
  );
  assert.equal(
    (await deliver({ ...request, message: "second" }, () => {})).sent,
    true,
  );
  assert.equal(state.target.tab, 3);
  assert.deepEqual(stats(), { injections: 1, sends: 2 });
});
test("route changed between discovery and insertion", async () => {
  const { tabs, api, stats } = mock();
  tabs.push({ url: "https://chatgpt.com/c/original", id: 2 });
  api.tabs.get = async () => ({ url: "https://chatgpt.com/c/different" });
  assert.equal(
    (await deliver(request, () => {})).error,
    "Conversation changed",
  );
  assert.equal(stats().sends, 0);
});
test("rich editor waits for enabled send and verifies a new user turn", async () => {
  const { window: w } = new JSDOM(
    '<form><div contenteditable="true" class="ProseMirror"><p><br></p></div><button type="button" disabled aria-label="Send prompt">Send</button></form>',
    { url: "https://chatgpt.com/c/rich" },
  );
  Object.assign(globalThis, {
    window: w,
    document: w.document,
    location: w.location,
    HTMLTextAreaElement: w.HTMLTextAreaElement,
  });
  const el = document.querySelector("div")!,
    b = document.querySelector("button")!;
  document.execCommand = (_, show, text) => {
    el.textContent = text!;
    setTimeout(() => (b.disabled = false), 100);
    return true;
  };
  b.onclick = () => {
    const turn = document.createElement("article");
    turn.dataset.messageAuthorRole = "user";
    turn.textContent = el.textContent;
    document.body.append(turn);
    b.dataset.testid = "stop-button";
  };
  assert.deepEqual(await submit("multi\nline", "/c/rich", 600), {
    sent: true,
    generating: true,
  });
});
test("no send button never counts as success", async () => {
  const { window: w } = new JSDOM(
    '<textarea id="prompt-textarea"></textarea>',
    { url: "https://chatgpt.com/c/missing" },
  );
  Object.assign(globalThis, {
    window: w,
    document: w.document,
    location: w.location,
    HTMLTextAreaElement: w.HTMLTextAreaElement,
  });
  assert.match(
    (await submit("text", "/c/missing", 120)).error!,
    /Send button unavailable/,
  );
});
