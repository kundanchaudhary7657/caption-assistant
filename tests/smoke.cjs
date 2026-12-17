const { app } = require("electron"),
  fs = require("fs"),
  path = require("path"),
  os = require("os"),
  crypto = require("crypto"),
  WS = require("ws");
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "caption-smoke-"));
app.setPath("userData", profile);
require("electron").clipboard.writeText = () => {
  throw Error("Unexpected clipboard fallback");
};
const timeout = setTimeout(() => {
  console.error("Timeout");
  app.exit(1);
}, 16000);
app.on("browser-window-created", (_, win) => {
  win.hide();
  win.webContents.on("did-finish-load", async () => {
    try {
      const js = (s) => win.webContents.executeJavaScript(s);
      await new Promise((r) => setTimeout(r, 400));
      if ((await js('document.querySelectorAll("footer button").length')) !== 3)
        throw Error("Toolbar missing");
      const origin = "chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa";
      const sendNativeMessage = async (name, m) => {
        const input = Buffer.from(JSON.stringify(m));
        const size = Buffer.alloc(4);
        size.writeUInt32LE(input.length);
        const response = require("child_process").execFileSync(
          path.join(profile, "Bridge.exe"),
          [origin + "/"],
          { input: Buffer.concat([size, input]), windowsHide: true },
        );
        return JSON.parse(response.subarray(4).toString());
      };
      let receive, ws;
      const event = { addListener() {} };
      function storage(data) {
        return {
          data,
          setAccessLevel() {},
          async set(obj) {
            Object.assign(data, obj);
          },
          async get(k) {
            return Object.fromEntries(
              [k]
                .flat()
                .filter((x) => x in data)
                .map((x) => [x, data[x]]),
            );
          },
          async getKeys() {
            return Object.keys(data);
          },
          async remove(k) {
            delete data[k];
          },
        };
      }
      const local = storage({}),
        session = storage({});
      const chat = {
        id: 17,
        windowId: 9,
        url: "https://chatgpt.com/c/existing",
        active: true,
      };
      let draft,
        receiver,
        clicks = 0;
      const page = new (require("jsdom").JSDOM)(
        '<textarea id="prompt-textarea"></textarea><button data-testid="send-button">Send</button>',
        { url: chat.url, runScripts: "outside-only" },
      ).window;
      page.chrome = {
        runtime: {
          id: "mock",
          onMessage: {
            addListener(fn) {
              receiver = fn;
            },
          },
        },
      };
      page.TextEncoder = TextEncoder;
      page.TextDecoder = TextDecoder;
      page.document.querySelector("button").onclick = () => {
        clicks++;
        const turn = page.document.createElement("div");
        turn.dataset.messageAuthorRole = "user";
        turn.textContent = page.document.querySelector("textarea").value;
        page.document.body.append(turn);
        page.document.querySelector("textarea").value = "";
      };
      page.eval(fs.readFileSync("extension/chatgpt-integration.js", "utf8"));
      const chrome = {
        runtime: {
          sendNativeMessage,
          onMessage: {
            addListener(fn) {
              receive = fn;
            },
          },
        },
        storage: { local, session },
        windows: {
          getLastFocused: async () => ({ id: 9 }),
          update: async () => {},
        },
        tabs: {
          onUpdated: event,
          onRemoved: event,
          query: async ({ url }) =>
            !url || url.includes("chatgpt") ? [chat] : [],
          get: async () => chat,
          update: async () => {},
          sendMessage: async (id, m) => {
            if (id !== 17) throw Error("Wrong tab");
            draft = m;
            return new Promise((resolve) => receiver(m, {}, resolve));
          },
        },
        alarms: { create() {}, onAlarm: event },
      };
      class Client extends WS {
        constructor(url) {
          super(url, { origin: origin });
          ws = this;
        }
      }
      require("vm").runInNewContext(
        fs.readFileSync("extension/background.js", "utf8"),
        {
          console,
          chrome,
          WebSocket: Client,
          crypto: crypto.webcrypto,
          TextEncoder,
          TextDecoder,
          setTimeout,
          clearTimeout,
          setInterval,
          clearInterval,
          URL,
        },
      );
      while (!session.data.connected)
        await new Promise((r) => setTimeout(r, 50));
      const { JSDOM } = require("jsdom");
      const dom = new JSDOM(
        '<div role="region" aria-label="Captions"><div class="nMcdL"><div class="ygicle"></div></div></div>',
        { runScripts: "outside-only" },
      );
      const w = dom.window;
      w.chrome = {
        runtime: {
          id: "mock",
          onMessage: { addListener() {} },
          sendMessage: async (m) => {
            receive(
              m,
              { origin: "https://meet.google.com", tab: { id: 5 } },
              () => {},
            );
          },
        },
      };
      w.eval(fs.readFileSync("extension/meet-capture.js", "utf8"));
      const times = [];
      for (let i = 0; i < 12; i++) {
        const value = "Caption number " + i;
        const done = js(
          `new Promise(resolve=>{const observer=new MutationObserver(()=>{if(document.querySelector('main').textContent.includes('${value}')){observer.disconnect();resolve(Date.now())}});observer.observe(document.body,{subtree:true,childList:true,characterData:true})})`,
        );
        await new Promise((r) => setTimeout(r, 40));
        const start = Date.now();
        w.document.querySelector(".ygicle").textContent = value;
        times.push((await done) - start);
      }
      console.log("DOM to React commit (ms)", JSON.stringify(times));
      await new Promise((r) => setTimeout(r, 150));
      if (Object.keys(local.data).length !== 0)
        throw Error("Queue not acknowledged");
      await js("document.querySelector('footer button:last-child').click()");
      await new Promise((r) => setTimeout(r, 150));
      if ((await js("document.querySelectorAll('article').length")) !== 1)
        throw Error("History mismatch");
      await js("document.querySelector('footer button:nth-child(2)').click()");
      await new Promise((r) => setTimeout(r, 850));
      if (
        !draft?.message.includes("Caption number 11") ||
        draft.path !== "/c/existing" ||
        clicks !== 1 ||
        !(await js(
          "document.querySelector(\u0027output\u0027)?.textContent.includes(\u0027Message sent to ChatGPT\u0027)",
        ))
      )
        throw Error("Automatic destination failed");
      clearTimeout(timeout);
      ws.close();
      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
});
require("../dist/main.cjs");
