// Build two private rehearsal versions and exercise the same signed installer as a portable release.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { appendFile, cp, copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { signManifest } from "./sign-desktop-release.mjs";

if (process.platform !== "win32") throw Error("Run on a Windows x64 build machine");
const root = resolve("."),
  artifacts = join(root, "target", "nsh-validation");
await mkdir(artifacts, { recursive: true });
const run = await mkdtemp(join(artifacts, "signed-upgrade-"));
const { version: originalVersion } = JSON.parse(await readFile(join(root, "desktop/nsh.json"), "utf8"));
const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(originalVersion);
assert(parts, "Expected a production desktop version");
const candidateVersion = `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}`;
const source = join(run, "source"),
  legacyName = `BingWallpaperLib-v${candidateVersion}-windows-x64.exe`,
  downloadName = "BingWallpaperLib.exe";
const candidate = join(run, "new.exe"),
  original = join(run, "old.exe");
const profile = join(run, "profile", "BingWallpaperLib");
const notes = { en: "Verified English release notes", zh: "已验证的中文更新日志" };
const id = "cn.lgxng.wallpaper.rehearsal." + run.split("-").pop().toLowerCase();
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const env = {
  ...process.env,
  BING_WALLPAPER_UPDATE_PUBLIC_KEY: publicKey.export({ format: "jwk" }).x,
  BING_WALLPAPER_TEST_PROFILE: join(run, "profile"),
};
async function command(program, args, options = {}) {
  const child = spawn(program, args, { env, stdio: "inherit", windowsHide: true, ...options });
  const [code] = await once(child, "exit");
  assert.equal(code, 0, program + " failed");
}
async function digest(path) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest("hex") };
}
async function replace(file, before, after) {
  const path = join(source, file),
    text = await readFile(path, "utf8");
  const result = text.replaceAll(before, after);
  assert.notEqual(result, text, file);
  await writeFile(path, result);
}
for (const path of [
  "ico",
  "src",
  "assets/data",
  "vendor/nsh-platform-windows",
  "vendor/nsh-engine",
  "desktop/icon.png",
  "desktop/nsh.json",
  "desktop/windows/Cargo.toml",
  "desktop/windows/Cargo.lock",
  "desktop/windows/build.rs",
  "desktop/windows/src",
  "desktop/codec/runtime",
  "desktop/windows/compatibility.manifest",
  // Keep the build script, verified poster lengths and future native inputs
  // together. Cargo needs these even when the test reuses compiled bytecode.
  "desktop/ext/wallpaper-native",
  "desktop/.nsh/out/bundle.nshc",
  "desktop/.nsh/out/capabilities.json",
]) {
  await cp(join(root, path), join(source, path), {
    recursive: true,
    filter: (file) => basename(file) !== "target",
  });
}
// Reuse dependency artifacts while keeping the normal desktop launcher available to the maintainer.
await appendFile(join(source, "desktop/windows/Cargo.toml"),
  '\n[[bin]]\nname = "wallpaper-update-rehearsal"\npath = "src/main.rs"\n');
await replace("desktop/windows/src/main.rs", "cn.lgxng.bingwallpaperlib", id);
await replace("desktop/windows/src/legacy_profile.rs", "BingWallpaperLib_SingleInstance", id + ".legacy");
await replace("src/startup.rs", 'const VALUE_NAME: &str = "BingWallpaperLib"', 'const VALUE_NAME: &str = "' + id + '"');
await replace("src/task_scheduler.rs", "BingWallpaperLibPeriodicWallpaper", id + ".periodic");
await replace("desktop/ext/wallpaper-native/src/registration.rs", "BingWallpaperLibDailyWallpaper", id + ".daily");
await mkdir(profile, { recursive: true });
await writeFile(join(profile, "settings.json"), JSON.stringify({ auto_update_enabled: false }));
const target = join(root, "target", "nsh-cargo"),
  arch = "x86_64-pc-windows-msvc";
async function build(out) {
  await command("cargo", [
    "build",
    "--bin",
    "wallpaper-update-rehearsal",
    "--release",
    "--locked",
    "--config",
    "profile.release.package.wallpaper-native.debug-assertions=true",
    "--target",
    arch,
    "--target-dir",
    target,
    "--manifest-path",
    join(source, "desktop/windows/Cargo.toml"),
  ]);
  await copyFile(join(target, arch, "release", "wallpaper-update-rehearsal.exe"), out);
}
await build(original);
for (const path of ["desktop/windows/Cargo.toml", "desktop/ext/wallpaper-native/Cargo.toml"])
  await replace(path, `version = "${originalVersion}"`, `version = "${candidateVersion}"`);
await replace("desktop/nsh.json", `"version": "${originalVersion}"`, `"version": "${candidateVersion}"`);
const lock = join(source, "desktop/windows/Cargo.lock");
await writeFile(
  lock,
  (await readFile(lock, "utf8")).replace(
    /(name = "(?:wallpaper-native|bing-wallpaper-desktop)"\r?\nversion = ")([^"]+)/g,
    (_match, prefix, version) => {
      assert.equal(version, originalVersion);
      return prefix + candidateVersion;
    },
  ),
);
await build(candidate);
async function stopIsolatedWindow(executable) {
  // The path is an environment value; look up only this rehearsal's process.
  await command(
    "pwsh.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($env:BING_REHEARSAL_EXE)) -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:BING_REHEARSAL_EXE } | ForEach-Object { $_.Kill(); if (-not $_.WaitForExit(10000)) { throw 'The rehearsal window did not exit' } }; exit 0",
    ],
    { env: { ...env, BING_REHEARSAL_EXE: executable } },
  );
}
async function verifyVisibleNotes(executable, text) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes",
    ". (Join-Path $PWD 'scripts/windows-uia-read.ps1')",
    "$limit = [DateTime]::UtcNow.AddSeconds(20)",
    "$match = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $env:BING_REHEARSAL_NOTES)",
    "do {",
    "  $process = Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($env:BING_REHEARSAL_EXE)) -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $env:BING_REHEARSAL_EXE } | Select-Object -First 1",
    "  if ($process -and $process.MainWindowHandle -ne 0) {",
    "    if (Read-WindowTree -App $process -Condition $match -First) { exit 0 }",
    "  }",
    "  Start-Sleep -Milliseconds 200",
    "} while ([DateTime]::UtcNow -lt $limit)",
    "throw 'Expected regional release notes were absent from the replacement window'",
  ].join("\n");
  await command("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...env, BING_REHEARSAL_EXE: executable, BING_REHEARSAL_NOTES: text },
  });
}
async function exercise(file, success, provider = "GitHub") {
  const install = join(run, success ? provider : "rollback");
  await mkdir(install);
  // Users who installed the old portable filename must keep working shortcuts.
  const oldName = "BingWallpaperLib-v0.3.5-windows-x64.exe";
  const executable = join(install, provider === "GitCode" ? oldName : "BingWallpaperLib.exe");
  const staging = join(profile, "updates", provider, candidateVersion);
  await mkdir(staging, { recursive: true });
  await writeFile(join(profile, "update-region"), provider === "GitCode" ? "cn" : "international");
  await copyFile(original, executable);
  await copyFile(file, join(staging, downloadName));
  const signature = signManifest(
    {
      format: 1,
      version: candidateVersion,
      notes,
      artifacts: [
        {
          os: "windows",
          arch: "x64",
          minimumSystem: "10.0.17763",
          filename: legacyName,
          downloadName,
          ...(await digest(file)),
        },
      ],
    },
    privateKey,
  );
  await writeFile(join(staging, "signed-release.json"), JSON.stringify(signature));
  const proc = spawn(executable, ["--install-wallpaper-update", candidateVersion], {
    env,
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const end = once(proc, "exit");
  let staged = false,
    output = "";
  const lines = createInterface({ input: proc.stdout });
  lines.on("line", (line) => {
    output += line + "\n";
    if (line === "BING-WALLPAPER-STAGED") {
      staged = true;
      proc.stdin.end("1");
    }
  });
  const timer = setTimeout(() => proc.kill(), 180000);
  try {
    const [code] = await end;
    assert.ok(staged, output);
    assert.equal(code === 0, success, output);
    assert.deepEqual(await digest(executable), await digest(success ? candidate : original));
    if (success) await verifyVisibleNotes(executable, provider === "GitCode" ? notes.zh : notes.en);
    // The replacement waits for the mapped supervisor to exit before unlinking it.
    const remains = async () => (await readdir(install)).filter(entry => entry.startsWith(".bing-wallpaper-upgrade-"));
    for (let attempt=0; attempt < 70 && (await remains()).length; ++attempt) {
      await new Promise(resolve => setTimeout(resolve,100));
    }
    assert.deepEqual(await remains(), [], "the installer left a staging directory");
    assert.deepEqual(await readdir(install), [basename(executable)], "the installer changed the portable filename");
  } finally {
    clearTimeout(timer);
    lines.close();
    await stopIsolatedWindow(executable);
  }
}
await exercise(candidate, true);
await exercise(candidate, true, "GitCode");
const broken = join(run, "broken");
await writeFile(broken, "unlaunchable test payload");
await exercise(broken, false);

await writeFile(
  join(run, "result.json"),
  JSON.stringify(
    { old: await digest(original), updated: await digest(candidate), success: true, rollback: true, displayedNotes: ["GitHub/en", "GitCode/zh"] },
    null,
    2,
  ),
);
console.log(
  "PASS · signed portable upgrade, real NSH startup acknowledgement and failed-launch rollback",
  run,
);
