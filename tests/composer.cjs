// No external navigation. An ephemeral partition handles every HTTPS request locally.
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
app.setPath(
  "userData",
  fs.mkdtempSync(path.join(os.tmpdir(), "caption-composer-")),
);
app
  .whenReady()
  .then(async () => {
    const sandbox = session.fromPartition("mock-composer");
    sandbox.protocol.handle(
      "https",
      () =>
        new Response(
          '<section style="display:none"><form><div contenteditable="true" class="ProseMirror">Hidden draft</div><button type="submit" aria-label="Send" disabled></button></form></section><form><div contenteditable="true" id="live-input" class="ProseMirror"><p><br></p></div><button disabled type="button" data-testid="send-button">Send</button></form>',
          { headers: { "Content-Type": "text/html" } },
        ),
    );
    const win = new BrowserWindow({
      show: false,
      webPreferences: { session: sandbox, backgroundThrottling: false },
    });
    await win.loadURL("https://chatgpt.com/c/mock");
    const js = (s) => win.webContents.executeJavaScript(s);
    await js(`window.chrome={runtime:{id:"fixture",onMessage:{addListener(fn){window.receive=fn}}}}
const box=document.querySelector('#live-input'),button=document.querySelector('button[data-testid]')
window.count=0
box.oninput=()=>button.disabled=false
button.onclick=()=>{count++;const turn=document.createElement("article");turn.dataset.messageAuthorRole="user";turn.innerText=box.innerText;document.body.append(turn);box.replaceChildren();button.dataset.testid="stop-button"};void 0`);
    await js(fs.readFileSync("extension/chatgpt-integration.js", "utf8"));
    const request = {
      kind: "submit-v2",
      id: crypto.randomUUID(),
      path: "/c/mock",
      route: "/c/mock",
      expires: Date.now() + 10000,
      message:
        "Answer the latest interview question following the prompt I provided at the start of this ChatGPT conversation. Use my resume, the job description, and the previous context in this conversation.\nHow are you?",
    };
    const run = () =>
      js(
        "new Promise(resolve=>window.receive(" +
          JSON.stringify(request) +
          ",{},resolve))",
      );
    const first = await run(),
      second = await run();
    console.log(first, second);
    if (
      (await js(
        "document.querySelector('section .ProseMirror').textContent",
      )) !== "Hidden draft"
    )
      throw Error("Hidden draft modified");
    if (
      !first.sent ||
      !first.generating ||
      !second.error ||
      (await js("count")) !== 1
    )
      throw Error("Chromium composer failure");
    await js(`window.errors=0;window.calls=0;window.onerror=()=>errors++;window.onunhandledrejection=()=>errors++;
    chrome.runtime.sendMessage=()=>{calls++;throw Error("Extension context invalidated.")};
    document.body.insertAdjacentHTML('beforeend','<div data-message-author-role="assistant">One</div>')`);
    await new Promise((r) => setTimeout(r, 300));
    const calls = await js("calls");
    await js("document.body.lastElementChild.textContent='One two'");
    await new Promise((r) => setTimeout(r, 300));
    if (!calls || (await js("errors")) || (await js("calls")) !== calls)
      throw Error("Invalidated observer remained active");
    console.log("Invalidated observer stopped safely");
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
setTimeout(() => app.exit(1), 18000);
