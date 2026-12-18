import { readFileSync, writeFileSync } from "node:fs";
let path = "",
  timer: ReturnType<typeof setTimeout> | undefined;
export function enableTrace(file: string) {
  path = file;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    for (const { time, stage, value } of saved.slice(-400)) {
      if (
        typeof time === "string" &&
        /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(time) &&
        typeof stage === "string" &&
        /^[a-z]+\.[a-z_]+$/.test(stage) &&
        Number.isSafeInteger(value)
      )
        events.push({ time, stage, value });
    }
  } catch {}
  trace("electron.start");
}
export function flushTrace() {
  clearTimeout(timer);
  timer = undefined;
  if (path)
    try {
      writeFileSync(path, JSON.stringify(events));
    } catch {}
}
type Event = { time: string; stage: string; value: number };
const events: Event[] = [];
export function trace(stage: string, value = 0) {
  events.push({ time: new Date().toISOString(), stage, value });
  if (events.length > 400) events.shift();
  if (path && !timer) timer = setTimeout(flushTrace, 500);
}
export function answerDiagnostics() {
  return events;
}
