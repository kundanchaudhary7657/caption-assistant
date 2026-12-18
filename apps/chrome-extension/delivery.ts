import { debug } from "../../packages/shared/connection";
import { candidates, choose, conversation, type Choice } from "./targets";
import { sign, turnProof } from "../../packages/shared/protocol";
type Request = { id: string; message: string };
type Result = {
  recovery?: { tab: number; proof: string };
  error?: string;
  sent?: boolean;
  generating?: boolean;
};
const fail = (error: string) => ({ error });
async function probe(tab: number) {
  const check = () =>
    chrome.tabs.sendMessage(tab, { kind: "probe" }, { frameId: 0 });
  try {
    const p = await check();
    if (p?.version === 5) return p;
  } catch {}
  await chrome.scripting.executeScript({
    target: { tabId: tab },
    files: ["chatgpt-integration.js"],
  });
  const p = await check();
  if (p?.version !== 5) throw Error("outdated");
  return p;
}
let sending = false;
export async function deliver(
  data: Request,
  progress: (tab: number) => void,
): Promise<Result> {
  if (sending) return fail("Send in progress");
  sending = true;
  let dispatched = false;
  try {
    const session = chrome.storage.session;
    const { target, previous } = await session.get<{
      target?: Choice;
      previous?: string;
    }>(["target", "previous"]);
    const win = await chrome.windows.getLastFocused();
    const tabs = (await chrome.tabs.query({})).filter(
      (t) => t.id !== undefined && t.url?.startsWith("https://chatgpt.com/"),
    );
    debug("ChatGPT tabs found", tabs.length);
    if (!tabs.length)
      return fail(
        "No ChatGPT tab visible in this Chrome profile. Check site access",
      );
    const items = candidates(tabs, win.id);
    let inaccessible = false;
    await Promise.all(
      tabs
        .filter((t) => !conversation(t.url!) && !t.discarded)
        .map(async (t) => {
          try {
            const p = await probe(t.id!);
            if (
              p.path &&
              conversation("https://chatgpt.com" + p.path) === p.path
            )
              items.push({
                tab: t.id!,
                path: p.path,
                title: t.title || "ChatGPT",
                at: t.lastAccessed ?? 0,
                focused: t.active && t.windowId === win.id,
              });
          } catch {
            inaccessible = true;
          }
        }),
    );
    items.sort((a, b) => b.at - a.at);
    if (!items.length)
      return fail(
        inaccessible
          ? "Cannot access ChatGPT. Check extension site access"
          : "No saved conversation detected in this Chrome profile",
      );
    const remembered = items.find(
      (t) => t.tab === target?.tab && t.path === target.path,
    );
    const selected =
      remembered ?? (items.length === 1 ? items[0] : await choose(items));
    if (!selected) return fail("Cancelled");
    const hash = await sign(selected.path, data.message);
    if (previous === hash) return fail("Duplicate send blocked");
    const tab = await chrome.tabs.get(selected.tab);
    if (!tab.url || tab.url !== tabs.find((t) => t.id === selected.tab)?.url)
      return fail("Conversation changed");
    await chrome.tabs.update(selected.tab, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    const page = await probe(selected.tab);
    if (page.path !== selected.path || page.route !== new URL(tab.url).pathname)
      return fail("Conversation changed");
    await session.set({ target: selected });
    progress(selected.tab);
    await session.set({ previous: hash });
    dispatched = true;
    const result = await chrome.tabs.sendMessage(
      selected.tab,
      {
        ...data,
        kind: "submit-v2",
        path: selected.path,
        route: page.route,
        expires: Date.now() + 10000,
      },
      { frameId: 0 },
    );
    debug(result?.sent === true ? "submission verified" : "submission failed");
    if (result?.sent === true)
      return {
        sent: true,
        generating: result.generating === true,
        recovery: {
          tab: selected.tab,
          proof: await turnProof(data.id, selected.path, data.message),
        },
      };
    if (!result?.error)
      return fail("Submission unconfirmed. Check chat before retrying");
    if (!/unconfirmed|interaction failed|Duplicate/.test(result.error))
      await session.remove("previous");
    return fail(result.error);
  } catch {
    return fail(
      dispatched
        ? "Submission unconfirmed. Check chat before retrying"
        : "ChatGPT tab unavailable. Check extension site access",
    );
  } finally {
    sending = false;
  }
}
