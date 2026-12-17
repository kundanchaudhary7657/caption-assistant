import React, { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import type { Caption } from "../../../packages/shared/protocol";
import type { API } from "../electron/preload";
import "./style.css";
const api = (window as any).captions as API;
type Session = { session: string; at: number };
const stamp = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const Line = React.memo(({ row }: { row: Caption }) => (
  <article>
    <small>
      {row.speaker || "Speaker"}{" "}
      <time>{new Date(row.at).toLocaleTimeString()}</time>
    </small>
    <div>
      {row.text}
      {!row.final && <i />}
    </div>
  </article>
));
function App() {
  const [sessions, list] = useState<Session[]>([]),
    [active, setActive] = useState<string[]>([]),
    [online, connect] = useState(false),
    [listening, setListening] = useState(false),
    [history, open] = useState(false),
    [selected, select] = useState(""),
    [rows, set] = useState<Caption[]>([]),
    [note, show] = useState(""),
    [busy, lock] = useState(false);
  const timer = useRef<number>(0),
    panel = useRef<HTMLElement>(null),
    follow = useRef(true);
  const id = history ? selected : online ? active.at(-1) || "" : "";
  function flash(s: string) {
    show(s);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => show(""), 3500);
  }
  const updates = useRef<(row: Caption) => void>(() => {});
  useEffect(() => {
    function receive(data: any) {
      if (data.listening !== undefined) setListening(data.listening);
      if (data.sessions) list(data.sessions);
      if (data.active) setActive(data.active);
      if (data.connected !== undefined) connect(data.connected);
      if (data.progress) {
        clearTimeout(timer.current);
        show(data.progress);
      }
      if (data.error) flash(data.error);
      if (data.row) {
        const r = data.row;
        list((old) =>
          old.some((s) => s.session === r.session)
            ? old
            : [{ session: r.session, at: r.at }, ...old].sort(
                (a, b) => b.at - a.at,
              ),
        );
        updates.current(r);
      }
    }
    api.subscribe(receive);
    api
      .state()
      .then(receive)
      .catch(() => flash("History unavailable"));
  }, []);
  useEffect(() => {
    set([]);
    follow.current = true;
    if (!id) return;
    let alive = true,
      loading = true;
    const queue: Caption[] = [];
    function patch(row: Caption) {
      if (!alive || row.session !== id) return;
      if (loading) {
        queue.push(row);
        return;
      }
      set((old) => {
        const next = old.slice(),
          index = next.findLastIndex((r) => r.id === row.id);
        if (index < 0) {
          next.push(row);
          if (row.at < (old.at(-1)?.at ?? 0)) next.sort((a, b) => a.at - b.at);
        } else if (next[index].rev < row.rev) next[index] = row;
        return history ? next : next.slice(-150);
      });
    }
    updates.current = patch;
    api
      .rows(id, history)
      .then((data) => {
        if (alive) {
          set(data);
          loading = false;
          queue.forEach(patch);
        }
      })
      .catch(() => flash("History unavailable"));
    return () => {
      alive = false;
    };
  }, [id, history]);
  useEffect(() => {
    const p = panel.current;
    if (p && follow.current) p.scrollTop = p.scrollHeight;
  }, [rows]);
  async function action(fn: () => Promise<string | void>, success = "Copied") {
    lock(true);
    try {
      flash((await fn()) || success);
    } catch {
      flash("Action failed");
    } finally {
      lock(false);
    }
  }
  return (
    <>
      <header>
        <b>▥</b> {history ? "HISTORY" : "LIVE CAPTION ASSISTANT"}
        <span
          title={
            listening
              ? online
                ? "Receiver listening / Chrome authenticated"
                : "Receiver listening / waiting for Chrome"
              : "Receiver offline"
          }
          className={online && active.length ? "on" : ""}
        >
          ●{" "}
          {online
            ? active.length
              ? "LIVE"
              : "WAITING"
            : listening
              ? "CONNECTING"
              : "OFFLINE"}
        </span>
      </header>
      {history && (
        <select value={selected} onChange={(e) => select(e.target.value)}>
          {sessions.map((s) => (
            <option key={s.session} value={s.session}>
              {stamp(s.at)} · {s.session.slice(0, 5)}
            </option>
          ))}
        </select>
      )}
      <main
        ref={panel}
        onScroll={(e) => {
          const p = e.currentTarget;
          follow.current = p.scrollHeight - p.clientHeight - p.scrollTop < 35;
        }}
      >
        {id && rows[0]?.session === id ? (
          rows.map((row) => <Line key={row.id} row={row} />)
        ) : (
          <section>
            {history ? "No saved captions" : "Waiting for captions"}
          </section>
        )}
      </main>
      {note && <output>{note}</output>}
      <footer>
        <button
          disabled={!id || rows[0]?.session !== id || busy}
          onClick={() => action(() => api.copy(id))}
        >
          Copy
        </button>
        <button
          disabled={!online || !id || rows[0]?.session !== id || busy}
          onClick={() => {
            clearTimeout(timer.current);
            show("Finding ChatGPT conversation...");
            action(() => api.send(id));
          }}
        >
          Send to ChatGPT
        </button>
        <button
          onClick={() => {
            select(
              sessions.some((s) => s.session === id)
                ? id
                : sessions[0]?.session || "",
            );
            open(!history);
          }}
        >
          {history ? "Back" : "History"}
        </button>
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
