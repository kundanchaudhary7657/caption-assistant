// Opt-in only. Test content is written to the real editor after checking it is empty.
const { spawn, execFileSync } = require("node:child_process");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const path = require("node:path");
const verify =
  "Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes\n$a=[System.Windows.Automation.AutomationElement];$scope=[System.Windows.Automation.TreeScope]\n$proc=Get-Process 'SwiftBridge Mentor'\n$c=New-Object System.Windows.Automation.PropertyCondition($a::ProcessIdProperty,$proc.Id)\n$w=$a::RootElement.FindAll($scope::Children,$c) | Where-Object {$_.Current.ClassName -eq 'AnswerPopout'}\n$edit=$w.FindFirst($scope::Descendants,(New-Object System.Windows.Automation.PropertyCondition($a::AutomationIdProperty,'QApplication.AnswerPopout.root.RichDocEdit')))\n$t=$edit.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern);$v=$edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)\n\n$ErrorActionPreference='Stop'\nif($v.Current.IsReadOnly -or $v.Current.Value.Length -ne 0){throw 'A writable, empty Answer Document is required'}\n[Console]::WriteLine('READY')\nwhile($null -ne ($line=[Console]::ReadLine())){\n $sample=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))\n $limit=[DateTime]::UtcNow.AddSeconds(25)\n while($v.Current.Value -cne $sample -and [DateTime]::UtcNow -lt $limit){Start-Sleep -Milliseconds 10}\n if($v.Current.Value -cne $sample){[Console]::WriteLine('MISMATCH');break}\n [Console]::WriteLine('MATCH')\n}\nAdd-Type @'\nusing System;\nusing System.Runtime.InteropServices;\npublic class SwiftFixture {\n[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();\n[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h);\n[DllImport(\"user32.dll\")] public static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);\n}\n'@\n$h=[IntPtr]$w.Current.NativeWindowHandle\n$old=[SwiftFixture]::GetForegroundWindow()\nif($sample -and $v.Current.Value -ceq $sample){\n[SwiftFixture]::SetForegroundWindow($h) | Out-Null; $edit.SetFocus();Start-Sleep -Milliseconds 75\n$t.DocumentRange.Select()\nif($v.Current.Value -ceq $sample -and $edit.Current.HasKeyboardFocus -and [SwiftFixture]::GetForegroundWindow() -eq $h -and $t.GetSelection()[0].GetText(-1) -ceq $sample){\n[SwiftFixture]::SendMessage($h,256,[IntPtr]46,[IntPtr]1) | Out-Null\n[SwiftFixture]::SendMessage($h,257,[IntPtr]46,[IntPtr]1) | Out-Null\n\"after cleanup length=$($v.Current.Value.Length)\"}\nif([SwiftFixture]::GetForegroundWindow() -eq $h){[SwiftFixture]::SetForegroundWindow($old)|Out-Null}\n}";
module.exports = async function check(
  chat,
  overlay,
  dir,
  secondSend,
  restartDuringAnswer,
  reloadExtension,
) {
  const child = spawn("powershell.exe", ["-NoProfile", "-Command", verify], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const send = async (text) => {
    child.stdin.write(Buffer.from(text).toString("base64") + "\n");
    const result = (await lines.next()).value;
    if (result !== "MATCH")
      throw Error(
        "Verification failed: " +
          (await overlay.locator("output").allTextContents()),
      );
  };
  try {
    assert.equal((await lines.next()).value, "READY");
    const seed = "Earlier sample.";
    const checkpoint = path.join(
      require("node:os").tmpdir(),
      crypto.randomUUID() + ".checkpoint",
    );
    const exe = path.join(dir, "resources", "AnswerWriter.exe");
    const args = ["--empty-fixture", checkpoint];
    execFileSync(exe, args, {
      input:
        "initial|0|0|" +
        Buffer.from("Restart sample.").toString("base64") +
        "\n",
      windowsHide: true,
    });
    await send("Restart sample.");
    execFileSync(exe, args, {
      input: [
        ["first", 0, 0, "First answer.\n\nParagraph."],
        ["second", 0, 0, "Earlier"],
        ["second", 7, 0, " sample."],
      ]
        .map(
          ([id, offset, removed, text]) =>
            (offset ? "RELOCATE\nINTERRUPT\n" : "") +
            [id, offset, removed, Buffer.from(text).toString("base64")].join(
              "|",
            ) +
            "\n",
        )
        .join(""),
      windowsHide: true,
    });
    require("node:fs").unlinkSync(checkpoint);
    await send(seed);
    await chat.evaluate(() =>
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div data-message-author-role="assistant" data-message-id="sample-answer"><div class="markdown"></div></div>',
      ),
    );
    const times = [];
    for (const text of [
      "I have",
      "I have around",
      "I have around five years.",
      "I have around five years.\n\nSecond paragraph.",
      "I have around four years.\n\nSecond paragraph.",
    ]) {
      await overlay.bringToFront();
      const start = Date.now();
      await chat.locator(".markdown").evaluate((el, t) => {
        el.replaceChildren(
          ...t.split("\n\n").map((v) => {
            const n = document.createElement("p");
            n.textContent = v;
            return n;
          }),
        );
      }, text);
      await send(seed + "\n" + text.replaceAll("\n\n", "\n"));
      times.push(Date.now() - start);
    }
    console.log("Actual SwiftBridge readbacks in ms", times);
    await secondSend(async () => {
      const last = "I have around four years.\nSecond paragraph.";
      await chat
        .locator(".markdown p")
        .last()
        .evaluate((el) => el.append(" Continued."));
      await send(seed + "\n" + last + " Continued.");
      console.log("Original answer continued after busy Send");
      if (process.argv.includes("--soak")) {
        const started = Date.now();
        for (let i = 1; i <= 11; i++) {
          await new Promise((resolve) => setTimeout(resolve, 57000));
          await chat
            .locator(".markdown p")
            .last()
            .evaluate(
              (el, i) => (el.textContent = "Second paragraph. Continued. " + i),
              i,
            );
          await send(seed + "\n" + last + " Continued. " + i);
          console.log(
            "SwiftBridge elapsed seconds",
            Math.round((Date.now() - started) / 1000),
          );
        }
      }
    });
    await chat.evaluate(() =>
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div data-message-author-role="assistant" data-message-id="second"><div class="markdown">New</div></div>',
      ),
    );
    await send(seed + "\nNew");
    await chat
      .locator(".markdown")
      .last()
      .evaluate((el) => (el.textContent = "New answer."));
    await send(seed + "\nNew answer.");
    console.log("Previous answer replaced and second answer streamed");
    if (process.argv.includes("--recovery")) {
      await restartDuringAnswer();
      await send(seed + "\nNew answer. Continued.");
      console.log("Resumed after desktop restart");
      await reloadExtension();
      await send(seed + "\nNew answer. Continued. Reattached.");
      console.log("Resumed after extension reload without resubmitting");
    }
  } finally {
    child.stdin.end();
    let cleaned = false;
    for (;;) {
      const line = await lines.next();
      if (line.done) break;
      if (line.value === "after cleanup length=0") cleaned = true;
    }
    console.log("Exact sample cleanup verified", cleaned);
    if (!cleaned) process.exitCode = 1;
  }
};
