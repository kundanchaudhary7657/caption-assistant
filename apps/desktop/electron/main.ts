import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  screen,
  dialog,
} from "electron";
import { enableTrace, flushTrace } from "./trace";
import { SwiftBridge } from "./answer-writer";
import { initialize, welcome } from "./integration";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { History } from "./database";
import { listen } from "./websocket-server";
import {
  format,
  prepare,
} from "../../../packages/transcript-engine/question-detector";
if (!app.requestSingleInstanceLock()) app.quit();
else
  app
    .whenReady()
    .then(async () => {
      const file = (name: string) => join(app.getPath("userData"), name);
      enableTrace(file("answer-trace.json"));
      app.on("before-quit", flushTrace);
      const db = new History(file("history.sqlite"));
      const key = initialize();
      let bounds = { width: 500, height: 350 };
      try {
        const saved = JSON.parse(readFileSync(file("bounds"), "utf8"));
        if (
          screen
            .getAllDisplays()
            .some(
              ({ workArea: a }) =>
                saved.x + 100 > a.x &&
                saved.x < a.x + a.width - 100 &&
                saved.y >= a.y &&
                saved.y < a.y + a.height - 40,
            )
        )
          bounds = saved;
      } catch {}
      const win = new BrowserWindow({
        ...bounds,
        minWidth: 390,
        minHeight: 250,
        alwaysOnTop: true,
        frame: false,
        roundedCorners: true,
        backgroundColor: "#11151c",
        webPreferences: {
          preload: join(__dirname, "preload.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      win.setAlwaysOnTop(true, "floating");
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      win.on("close", () => {
        try {
          writeFileSync(file("bounds"), JSON.stringify(win.getBounds()));
        } catch {}
      });
      win.on("closed", () => app.quit());
      const writer = new SwiftBridge((error) => {
        if (!win.isDestroyed()) win.webContents.send("update", { error });
      });
      app.on("before-quit", () => writer.close());
      const bridge = listen(
        key,
        db,
        (data) => {
          if (!win.isDestroyed()) win.webContents.send("update", data);
        },
        undefined,
        writer,
      );
      ipcMain.handle("state", () => ({
        ...bridge.state(),
        sessions: db.sessions(),
      }));
      ipcMain.handle("rows", (_, session: string, all: boolean) =>
        db.read(session, all ? -1 : 150),
      );

      ipcMain.handle("copy", (_, session: string) =>
        clipboard.writeText(format(db.read(session))),
      );
      ipcMain.handle("send", async (_, session: string) => {
        const { message, batch, more } = prepare(db.unsent(session));
        if (!batch.length) return "No new captions to send";
        const error = await bridge.deliver(message);
        if (error === "sent" || error === "generating") {
          try {
            db.confirm(batch);
          } catch {
            return "Message sent, but progress could not be saved. Check chat before retrying.";
          }
          if (more)
            return "Message sent to ChatGPT. Send again for remaining captions";
        }
        if (error === "sent") return "Message sent to ChatGPT";
        if (error === "generating")
          return "Message sent to ChatGPT. ChatGPT is generating an answer";
        if (
          error === "Cancelled" ||
          error === "ChatGPT is generating an answer" ||
          error === "Duplicate send blocked"
        )
          return error;
        return "Unable to send: " + error;
      });
      app.on("second-instance", () => {
        win.restore();
        win.show();
        win.focus();
      });
      await win.loadFile(join(__dirname, "ui/index.html"));
      void welcome(win);
    })
    .catch((e) => {
      dialog.showErrorBox("Caption Assistant", String(e));
      app.quit();
    });
