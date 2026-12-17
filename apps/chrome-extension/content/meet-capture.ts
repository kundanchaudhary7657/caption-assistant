import { debug } from "../../../packages/shared/connection";
import { Engine } from "../../../packages/transcript-engine/incremental";
const area =
  '[role="region"][aria-label*="caption" i], [aria-live][aria-label*="caption" i], .a4cQT, .iOzk7, [data-caption-region], [role="region"][aria-label*="subtitle" i], [aria-label*="caption" i][role="log"]';
const block =
  "[data-caption-id],.nMcdL,.TBMuR,[data-caption-row],[data-speaker-id]";
const body = "[data-caption-text],.ygicle,.VbkSUe,.iTTPOb,.bh44bd";
const name = "[data-speaker],.NWpY1d,.zs7s8d";
export function observe(
  doc: Document,
  engine: Engine<Element | string>,
  status: (on: boolean) => void,
) {
  let active = false;
  const elements = new Map<Element | string, Element>();
  const keyFor = (row: Element) => row.getAttribute("data-caption-id") || row;
  function process(nodes: Node[]) {
    const dirty = new Set<Element>();
    function add(el: Element) {
      const row =
        el.closest(block) ??
        el.closest(body) ??
        el.closest(name)?.parentElement?.querySelector(body);
      if (row && row.closest(area)) dirty.add(row);
    }
    for (const node of nodes) {
      const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
      if (!el) continue;
      add(el);
      if (node.nodeType === 1 && node !== doc.body)
        el.querySelectorAll(block + "," + body).forEach(add);
    }
    for (const row of dirty)
      if (row.isConnected) elements.set(keyFor(row), row);
    for (const [key, node] of elements) {
      if (
        !node.isConnected ||
        keyFor(node) !== key ||
        !node.closest(area) ||
        node.closest('[aria-hidden="true"],[hidden]')
      ) {
        engine.finish(key);
        elements.delete(key);
      }
    }
    for (const row of dirty) {
      if (!row.isConnected || row.closest('[aria-hidden="true"],[hidden]'))
        continue;
      const parts = row.matches(body)
        ? [row]
        : Array.from(row.querySelectorAll(body)).filter(
            (x) => !x.querySelector(body) && !x.querySelector(name),
          );
      if (!parts.length && row.matches(block) && row.querySelector(name)) {
        const child = Array.from(row.children).filter(
          (x) =>
            !x.matches(name + ",button,[role=button],img,[aria-hidden=true]") &&
            !x.querySelector(name + ",button,[role=button],img") &&
            x.textContent?.trim(),
        );
        if (child.length === 1) parts.push(child[0]);
      }
      const text = parts
        .filter((x) => !x.closest('[aria-hidden="true"],[hidden]'))
        .map((x) => x.textContent)
        .join(" ")
        .trim();
      const speaker =
        (
          row.querySelector(name) ??
          (row.matches(body) ? row.parentElement?.querySelector(name) : null)
        )?.textContent?.trim() ?? "";
      if (text) engine.update(keyFor(row), speaker, text);
      else engine.finish(keyFor(row));
    }
    if (active !== !!engine.rows.size) status((active = !!engine.rows.size));
  }
  const observer = new MutationObserver((records) => {
    const nodes = new Set<Node>();
    for (const r of records) {
      if (
        r.type === "attributes" &&
        !(
          (r.target as Element).closest(area) ||
          (r.target as Element).querySelector(area)
        )
      )
        continue;
      if (r.type === "childList") {
        r.addedNodes.forEach((n) => nodes.add(n));
        if ((r.target as Element).closest?.(block + "," + body))
          nodes.add(r.target);
      } else nodes.add(r.target);
    }
    process([...nodes]);
  });
  observer.observe(doc.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["hidden", "aria-hidden", "data-caption-id", "aria-label"],
  });
  process([...doc.querySelectorAll(area)]);
  return () => {
    observer.disconnect();
    for (const k of engine.rows.keys()) engine.finish(k);
    status(false);
  };
}
const scope = globalThis as typeof globalThis & {
  captionCaptureV121?: boolean;
};
if (
  typeof chrome !== "undefined" &&
  chrome.runtime?.id &&
  !scope.captionCaptureV121
) {
  scope.captionCaptureV121 = true;
  const session = crypto.randomUUID();
  const post = (data: object) =>
    chrome.runtime
      .sendMessage({ ...data, session })
      .catch(() => debug("Meet worker unavailable"));
  const engine = new Engine<Element | string>(session, (row) => {
    debug("caption observed", row.rev);
    post({ kind: "save", row });
  });
  let live = false;
  const report = () => post({ kind: "live", live });
  const start = () =>
    observe(document, engine, (on) => {
      live = on;
      report();
    });
  let close = start();
  chrome.runtime.onMessage.addListener((m, _, respond) => {
    if (m.kind === "report") {
      report();
      respond({ attached: true });
    }
  });
  window.addEventListener("pagehide", () => close());
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) close = start();
  });
}
