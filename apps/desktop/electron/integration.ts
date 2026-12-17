import { app, dialog, shell, BrowserWindow } from "electron";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync, existsSync, readFileSync } from "node:fs";
export const origin = "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa";
const host = "local.captions.assistant";
export function initialize() {
  const root = app.getPath("userData");
  const resources = app.isPackaged
    ? process.resourcesPath
    : join(__dirname, "..");
  const source = join(resources, "Bridge.exe"),
    exe = join(root, "Bridge.exe");
  if (!existsSync(exe) || !readFileSync(source).equals(readFileSync(exe)))
    copyFileSync(source, exe);
  const key = execFileSync(exe, ["--desktop"], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
  if (key.length !== 44) throw Error("Windows connection key unavailable");
  if (
    !app.commandLine.hasSwitch("user-data-dir") &&
    !process.argv.some((arg) => arg.endsWith("smoke.cjs"))
  ) {
    const path = join(root, "native-host.json");
    writeFileSync(
      path,
      JSON.stringify({
        name: host,
        description: "Caption Assistant",
        path: exe,
        type: "stdio",
        allowed_origins: [origin + "/"],
      }),
    );
    execFileSync(
      join(process.env.SystemRoot!, "System32", "reg.exe"),
      [
        "add",
        "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\" + host,
        "/ve",
        "/t",
        "REG_SZ",
        "/d",
        path,
        "/f",
      ],
      { windowsHide: true },
    );
  }
  return key;
}
export async function welcome(win: BrowserWindow) {
  const marker = join(app.getPath("userData"), "chrome-setup-v2");
  if (
    !app.isPackaged ||
    app.commandLine.hasSwitch("user-data-dir") ||
    existsSync(marker)
  )
    return;
  const folder = join(process.resourcesPath, "extension");
  const { response } = await dialog.showMessageBox(win, {
    title: "Welcome to Caption Assistant",
    message: "Allow Chrome to share captions once",
    detail:
      "In Chrome, open chrome://extensions, enable Developer mode and choose Load unpacked. Select the extension folder shown below. Refresh any open Meet and ChatGPT tabs.\n\n" +
      folder,
    buttons: ["Show folder", "Already installed", "Later"],
    cancelId: 2,
  });
  if (response === 0) shell.showItemInFolder(folder);
  if (response !== 2) writeFileSync(marker, "1");
}
