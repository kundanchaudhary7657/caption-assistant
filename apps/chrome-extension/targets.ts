export function conversation(href: string) {
  const u = new URL(href);
  return u.origin === "https://chatgpt.com" &&
    /^\/(?!share\/|auth\/)(?:[\w.-]+\/)*c\/[\w-]+\/?$/.test(u.pathname)
    ? u.pathname
    : null;
}
export type Choice = {
  tab: number;
  path: string;
  title: string;
  at: number;
  focused: boolean;
};
export function candidates(tabs: chrome.tabs.Tab[], focused?: number) {
  return tabs
    .flatMap((t) => {
      const path = t.url && conversation(t.url);
      return !path || t.id === undefined
        ? []
        : [
            {
              tab: t.id,
              path,
              title: t.title || "ChatGPT",
              at: t.lastAccessed ?? 0,
              focused: t.active && t.windowId === focused,
            },
          ];
    })
    .sort((a, b) => b.at - a.at);
}
export function best(items: Choice[]) {
  if (items.length === 1) return items[0];
  return (
    items.find((t) => t.focused) ??
    (items.length > 1 && items[0].at > items[1].at ? items[0] : undefined)
  );
}
export async function choose(items: Choice[]) {
  const uuid = crypto.randomUUID(),
    url = chrome.runtime.getURL("choose.html") + "#" + uuid;
  await chrome.storage.session.set({ [uuid]: items });
  try {
    return await new Promise<Choice | undefined>((resolve, reject) => {
      let windowId: number | undefined;
      function finish(item?: Choice) {
        clearTimeout(timer);
        chrome.runtime.onMessage.removeListener(selected);
        chrome.windows.onRemoved.removeListener(closed);
        if (windowId !== undefined)
          chrome.windows.remove(windowId).catch(() => {});
        resolve(item);
      }
      function selected(m: any, sender: chrome.runtime.MessageSender) {
        if (
          sender.id === chrome.runtime.id &&
          sender.url?.split("#")[0] === url.split("#")[0] &&
          m.id === uuid
        )
          finish(items.find((t) => t.tab === m.tab));
      }
      function closed(id: number) {
        if (id === windowId) finish();
      }
      const timer = setTimeout(() => finish(), 40000);
      chrome.runtime.onMessage.addListener(selected);
      chrome.windows.onRemoved.addListener(closed);
      chrome.windows
        .create({ url, type: "popup", width: 460, height: 370, focused: true })
        .then((w) => (windowId = w?.id))
        .catch(() => finish());
    });
  } finally {
    await chrome.storage.session.remove(uuid);
  }
}
