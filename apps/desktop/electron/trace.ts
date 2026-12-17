type Event = { time: string; stage: string; value: number };
const events: Event[] = [];
export function trace(stage: string, value = 0) {
  events.push({ time: new Date().toISOString(), stage, value });
  if (events.length > 400) events.shift();
}
export function answerDiagnostics() {
  return events;
}
