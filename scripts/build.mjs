import { build } from "esbuild";
import { build as vite } from "vite";
import { copyFileSync } from "node:fs";
const define = {
  __CAPTION_DEBUG__: JSON.stringify(process.argv.includes("--diagnostics")),
};
const dir = "apps/chrome-extension/";
await build({
  entryPoints: [
    "background",
    "choose",
    "content/meet-capture",
    "content/chatgpt-integration",
  ].map((p) => dir + p + ".ts"),
  bundle: true,
  minify: true,
  define,
  outdir: "extension",
  entryNames: "[name]",
  target: "chrome120",
});
for (const name of ["manifest.json", "choose.html"])
  copyFileSync(dir + name, "extension/" + name);
if (!process.argv.includes("--extension")) {
  const { execFileSync } = await import("node:child_process");
  execFileSync(
    process.env.SystemRoot + "/Microsoft.NET/Framework64/v4.0.30319/csc.exe",
    [
      "/nologo",
      "/target:exe",
      "/reference:System.Security.dll",
      "/out:Bridge.exe",
      "scripts\\Bridge.cs",
    ],
    { windowsHide: true },
  );
  const fx = process.env.SystemRoot + "/Microsoft.NET/Framework64/v4.0.30319";
  execFileSync(
    fx + "/csc.exe",
    [
      "/nologo",
      "/out:AnswerWriter.exe",
      ...["UIAutomationClient", "UIAutomationTypes", "WindowsBase"].map(
        (n) => "/reference:" + fx + "/WPF/" + n + ".dll",
      ),
      "scripts\\AnswerWriter.cs",
    ],
    { windowsHide: true, stdio: "inherit" },
  );
  await build({
    entryPoints: ["main", "preload"].map(
      (p) => "apps/desktop/electron/" + p + ".ts",
    ),
    bundle: true,
    platform: "node",
    define,
    external: ["electron", "bufferutil", "utf-8-validate"],
    outdir: "dist",
    outExtension: { ".js": ".cjs" },
  });
  await vite({
    root: "apps/desktop",
    base: "./",
    build: { outDir: "../../dist/ui", emptyOutDir: true },
  });
}
