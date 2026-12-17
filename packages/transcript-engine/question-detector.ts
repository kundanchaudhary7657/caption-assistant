import type { Caption } from "../shared/protocol";
export const prompt =
  "Answer the latest interview question following the prompt I provided at the start of this ChatGPT conversation. Use my resume, the job description, and the previous context in this conversation.";
export function format(rows: Caption[]) {
  return rows
    .map((r) => (r.speaker ? r.speaker + ": " : "") + r.text)
    .join("\n");
}
export type PendingCaption = Caption & { sentText: string | null };
export function prepare(rows: PendingCaption[]) {
  const batch: Caption[] = [];
  let message = prompt;
  for (const row of rows) {
    const prior = row.sentText ?? "";
    if (prior === row.text) continue;
    const text = row.text.startsWith(prior)
      ? row.text.slice(prior.length).trimStart()
      : "[Correction] " + row.text;
    if (!text) continue;
    const line = format([{ ...row, text }]);
    if (message.length + 1 + line.length > 100000)
      return { message, batch, more: true };
    message += "\n" + line;
    batch.push(row);
  }
  return { message, batch, more: false };
}
