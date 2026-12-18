import { z } from "zod";
const id = z.string().uuid(),
  time = z.number().int().nonnegative().safe();
export const caption = z.object({
  id,
  session: id,
  speaker: z.string().max(300),
  text: z.string().min(1).max(60000),
  at: time,
  rev: time,
  final: z.boolean(),
});
export type Caption = z.infer<typeof caption>;
export const answer = z.object({
  kind: z.literal("answer"),
  id,
  response: z.string().min(1).max(256),
  seq: time,
  text: z.string().min(1).max(500000),
});
export const diagnostic = z.object({
  kind: z.literal("trace"),
  id,
  stage: z.string().regex(/^(dom|worker)\.[a-z_]{1,40}$/),
  value: time,
});
export const inbound = z.discriminatedUnion("kind", [
  diagnostic,
  answer,
  z.object({ kind: z.literal("save"), row: caption }),
  z.object({
    kind: z.literal("status"),
    sessions: z.array(id).max(100),
    version: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .optional(),
    meetTabs: z.number().int().nonnegative().optional(),
    scripts: z.number().int().nonnegative().optional(),
  }),
  z.object({
    kind: z.literal("sending"),
    id,
  }),
  z.object({
    kind: z.literal("result"),
    recovery: z
      .object({ tab: time, proof: z.string().regex(/^[a-f0-9]{64}$/) })
      .optional(),
    sent: z.boolean().optional(),
    generating: z.boolean().optional(),
    id,
    error: z.string().max(300).optional(),
  }),
]);
export const send = z.object({
  kind: z.literal("send"),
  id,
  message: z.string().max(100000),
});
export { url } from "./connection";
export function turnProof(id: string, path: string, text: string) {
  return sign(
    id,
    path + "\n" + text.replace(/[\s\u200b\u200c\u200d\ufeff]+/g, ""),
  );
}
export async function sign(secret: string, data: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return Array.from(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))),
    (n) => n.toString(16).padStart(2, "0"),
  ).join("");
}
