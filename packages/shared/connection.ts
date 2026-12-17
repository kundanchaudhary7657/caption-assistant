export const address = "127.0.0.1";
export const port = 37641;
export const url = "ws://" + address + ":" + port;
export function delayFor(attempt: number) {
  return Math.min(10000, 500 * 2 ** Math.min(5, Math.max(0, attempt)));
}
export function debug(event: string, detail?: number | string) {
  if (typeof __CAPTION_DEBUG__ !== "undefined" && __CAPTION_DEBUG__)
    console.debug("[Caption Assistant]", event, detail ?? "");
}
declare const __CAPTION_DEBUG__: boolean;
