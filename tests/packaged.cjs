const { chromium, _electron } = require("playwright-core");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "caption-packaged-"));
const dir = path.resolve("release/win-unpacked"),
  extension = path.join(root, "extension"),
  profile = path.join(root, "user");
const host = "local.captions.fixture" + crypto.randomUUID().replaceAll("-", "");
const key = "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\" + host;
const reg = (...args) => execFileSync("reg.exe", args, { windowsHide: true });
const health = async () =>
  await (await fetch("http://127.0.0.1:37641/health")).json();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
let app,
  context,
  registered = false;
async function launch() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    executablePath: path.join(dir, "Caption Assistant.exe"),
    args: ["--user-data-dir=" + profile],
    env,
    timeout: 16000,
  });
  const overlay = await app.firstWindow({ timeout: 12000 });
  await overlay.locator("footer").waitFor();
  assert.equal(await overlay.locator("footer button").count(), 3);
  assert.ok(fs.existsSync(path.join(profile, "connection.bin")));
  console.log("packaged receiver", await health());
  return overlay;
}
async function connected() {
  for (let i = 0; i < 80; i++) {
    const h = await health();
    if (h.authenticated && h.extensionVersion === "1.3.9") return h;
    await delay(250);
  }
  console.log(await health());
  throw Error("No updated extension handshake");
}
async function test() {
  if (await health().catch(() => null))
    throw Error("Close Caption Assistant before this test");
  fs.cpSync(path.join(dir, "resources", "extension"), extension, {
    recursive: true,
  });
  // Only the native host name changes so the test never replaces the user's registered host.
  const worker = path.join(extension, "background.js");
  const code = fs.readFileSync(worker, "utf8");
  assert.ok(code.includes("local.captions.assistant"));
  fs.writeFileSync(worker, code.replaceAll("local.captions.assistant", host));
  const manifest = path.join(root, "fixture.json");
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      name: host,
      path: path.join(profile, "Bridge.exe"),
      type: "stdio",
      description: "Caption test",
      allowed_origins: ["chrome-extension://kgocjhdkpeicllmgmllkimofgcbohofa/"],
    }),
  );
  reg("add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f");
  registered = true;
  async function browser() {
    context = await chromium.launchPersistentContext(
      path.join(root, "chrome"),
      {
        channel: "chromium",
        headless: true,
        args: [
          "--disable-extensions-except=" + extension,
          "--load-extension=" + extension,
        ],
      },
    );
    await context.route("**/*", (r) => {
      const url = new URL(r.request().url());
      if (url.hostname === "meet.google.com")
        return r.fulfill({
          contentType: "text/html",
          body: '<div role="region" aria-label="Captions"><div class="nMcdL"><span class="NWpY1d">Speaker</span><div class="ygicle"></div></div></div>',
        });
      if (url.hostname === "chatgpt.com")
        return r.fulfill({
          contentType: "text/html",
          body: `<form><div id="prompt-textarea" class="ProseMirror" contenteditable="true"><p><br></p></div><button type="button" data-testid="send-button" disabled>Send</button></form><script>const el=document.querySelector('div'),b=document.querySelector('button');el.oninput=()=>b.disabled=false;b.onclick=()=>{const a=document.createElement('article');a.dataset.messageAuthorRole='user';a.innerText=el.innerText;document.body.append(a);el.replaceChildren();b.dataset.testid='stop-button'}</script>`,
        });
      return r.abort();
    });
  }
  await browser();
  const meet = await context.newPage();
  await meet.goto("https://meet.google.com/abc-test-xyz");
  const chat = await context.newPage();
  await chat.goto("https://chatgpt.com/c/fixture");
  const caption = async (text) =>
    meet.locator(".ygicle").evaluate((n, s) => (n.textContent = s), text);
  await caption("Hello, hello.");
  await delay(1200);
  let overlay = await launch();
  console.log("extension authenticated", await connected());
  await overlay
    .getByText("Hello, hello.", { exact: true })
    .waitFor({ timeout: 6000 });
  await caption("Hello, hello. Hello!");
  await overlay
    .getByText("Hello, hello. Hello!", { exact: true })
    .waitFor({ timeout: 6000 });
  assert.equal(await overlay.locator("article").count(), 1);
  console.log("background Meet -> packaged overlay passed", await health());
  await app.close();
  app = undefined;
  await caption("Can you explain your recent project?");
  await delay(900);
  overlay = await launch();
  await connected();
  await overlay
    .getByText("Can you explain your recent project?", { exact: true })
    .waitFor({ timeout: 6000 });
  assert.equal(await overlay.locator("article").count(), 1);
  console.log("restart and replay passed");
  assert.equal((await health()).extensionVersion, "1.3.9");
  await overlay.getByRole("button", { name: "Send to ChatGPT" }).click();
  await overlay
    .locator("output")
    .filter({ hasText: "Message sent to ChatGPT" })
    .waitFor({ timeout: 10000 });
  assert.equal(await chat.locator("article").count(), 1);
  assert.equal(
    (await chat.locator("article").innerText()).replace(/\n\n(?=[^\n])/g, "\n"),
    "Answer the latest interview question following the prompt I provided at the start of this ChatGPT conversation. Use my resume, the job description, and the previous context in this conversation.\nSpeaker: Can you explain your recent project?",
  );
  assert.equal(chat.url(), "https://chatgpt.com/c/fixture");
  console.log("one verified synthetic ChatGPT submission");
  const followup = "Can you explain your recent project? What was the outcome?";
  async function secondSend(whileBusy) {
    const button = overlay.getByRole("button", { name: "Send to ChatGPT" });
    await button.click();
    await overlay
      .locator("output")
      .filter({ hasText: "No new captions" })
      .waitFor({ timeout: 4000 });
    await caption(followup);
    await overlay
      .getByText(followup, { exact: true })
      .waitFor({ timeout: 5000 });
    await button.click();
    await overlay
      .locator("output")
      .filter({ hasText: "ChatGPT is generating" })
      .waitFor({ timeout: 5000 });
    if (whileBusy) await whileBusy();
    await chat.locator("button").evaluate((b) => {
      b.dataset.testid = "send-button";
      b.disabled = true;
    });
    await button.click();
    await chat.locator("article").nth(1).waitFor({ timeout: 8000 });
    assert.equal(
      (await chat.locator("article").nth(1).innerText())
        .split(/\n+/)
        .slice(1)
        .join("\n"),
      "Speaker: What was the outcome?",
    );
    console.log("No duplicate, busy retry, incremental second Send passed");
  }
  async function restartDuringAnswer() {
    // Kill neither the browser nor the document. The same verified turn must resume.
    await delay(500);
    await app.close();
    app = undefined;
    await chat
      .locator(".markdown")
      .last()
      .evaluate((el) => el.append(" Continued."));
    await delay(350);
    overlay = await launch();
    await connected();
  }
  async function reloadExtension() {
    const worker = context
      .serviceWorkers()
      .find((w) => w.url().startsWith("chrome-extension://"));
    assert.ok(worker);
    const before = (await health()).authSuccesses;
    const reloadedAt = Date.now();
    context.on("serviceworker", () => console.log("Reloaded worker started"));
    const management = await context.newPage();
    await management.goto("chrome://extensions/");
    const mode = management.locator("#devMode");
    if (
      (await mode.getAttribute("aria-pressed")) !== "true" &&
      !(await mode.evaluate((el) => el.checked))
    )
      await mode.click();
    const card = management
      .locator("extensions-item")
      .filter({ hasText: "Caption Assistant" });
    await card.locator("#dev-reload-button").click({ timeout: 5000 });
    await management.close();
    for (let i = 0; i < 100; i++) {
      const h = await health();
      if (
        h.authSuccesses > before &&
        h.answerTrace.some(
          (e) =>
            e.stage === "worker.reattached" && Date.parse(e.time) > reloadedAt,
        )
      )
        break;
      await delay(160);
    }
    const h = await health();
    console.log(
      "After extension restart",
      h.authSuccesses,
      h.authFailures,
      h.authenticated,
      context.serviceWorkers().length,
    );
    assert.ok(h.authSuccesses > before, "Extension failed to reconnect");
    assert.ok(
      h.answerTrace.some(
        (e) =>
          e.stage === "worker.reattached" && Date.parse(e.time) > reloadedAt,
      ),
      "Missing verified observer reattachment",
    );
    if (!process.argv.includes("--swiftbridge")) return;
    await chat
      .locator(".markdown")
      .last()
      .evaluate((el) => el.append(" Reattached."));
    assert.equal(await chat.locator("article").count(), 2);
  }
  if (process.argv.includes("--swiftbridge"))
    await require("./swiftbridge.cjs")(
      chat,
      overlay,
      dir,
      secondSend,
      restartDuringAnswer,
      reloadExtension,
    );
  else {
    await secondSend();
    if (process.argv.includes("--recovery")) await reloadExtension();
  }
  await meet.close();
  await overlay
    .getByText("Waiting for captions", { exact: true })
    .waitFor({ timeout: 5000 });
  assert.equal(await overlay.locator("article").count(), 0);
  await overlay.getByRole("button", { name: "History" }).click();
  await overlay.getByText(followup, { exact: true }).waitFor({ timeout: 3000 });
  console.log("live/history separation passed");
  await overlay.getByRole("button", { name: "Back" }).click();
  await context.close();
  await browser();
  const next = await context.newPage();
  await next.goto("https://meet.google.com/xyz-test-abc");
  await connected();
  await next
    .locator(".ygicle")
    .evaluate((n) => (n.textContent = "Fresh session"));
  await overlay
    .getByText("Fresh session", { exact: true })
    .waitFor({ timeout: 6000 });
  assert.equal(await overlay.locator("article").count(), 1);
  console.log("browser restart and fresh session passed");
}
test()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await context?.close().catch(() => {});
    await app?.close().catch(() => {});
    if (registered) reg("delete", key, "/f");
  });
