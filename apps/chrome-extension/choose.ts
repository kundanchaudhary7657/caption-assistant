import type { Choice } from "./targets";
const id = location.hash.slice(1);
chrome.storage.session.get<Record<string, Choice[]>>(id).then((data) => {
  for (const item of data[id] ?? []) {
    const button = document.createElement("button");
    button.textContent =
      item.title + " · " + item.path.slice(-8) + " · Tab " + item.tab;
    button.onclick = () =>
      chrome.runtime.sendMessage({ id, tab: item.tab }).catch(() => {});
    document.body.append(button);
  }
});
