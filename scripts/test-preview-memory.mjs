// Observe NSH's decoded-image budget on a private copy of the native extension.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { nativeTestDirectory } from "./nsh-test-host.mjs";

const root = resolve(".");
const results = join(root, "target/nsh-validation");
await mkdir(results, { recursive: true });
const dir = await mkdtemp(join(results, "preview-memory-"));
// Measure the same TSX and native module the developer is about to package.
for (const path of ["desktop", "ico", "src", "assets/data", "vendor/nsh-platform-windows", "vendor/nsh-engine"]) {
  await cp(join(root, path), join(dir, path), {
    recursive: true,
    filter: (file) => ![".nsh", "target"].includes(basename(file)),
  });
}
const library = join(dir, "desktop/ext/wallpaper-native/src/lib.rs");
const original = await readFile(library, "utf8");
const measured = original.replace(
  "nsh_core::image::budget().clear();",
  `
        let memory = nsh_core::image::budget();
        let before = memory.used();
        memory.clear();
        let after = memory.used();
        use std::io::Write;
        let path = std::path::PathBuf::from(std::env::var_os("BING_WALLPAPER_TEST_PROFILE").unwrap()).join("budget.txt");
        let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(file, "{before} {after}").unwrap();
    `,
);
assert.notEqual(measured, original);
await writeFile(library, measured);
const config = join(dir, "profile/BingWallpaperLib");
await mkdir(config, { recursive: true });
await writeFile(join(config, "settings.json"), '{"language":"english","theme_preference":"light"}');
const target = { win32: "windows", linux: "linux" }[process.platform];
assert.ok(target, "The memory test needs a Windows or Linux host");
const dates = ["2026-11-25", "2026-11-24", "2026-11-23"];
// A fixed favorites list keeps the three cards visible past a year boundary
// and prevents the home carousel from changing the sample.
await writeFile(join(config, "favorites.json"), JSON.stringify(dates));
const testDir = join(dir, "desktop/.nsh");
// Reuse the generated host lock from nsh check when present. Resolving a
// different toolchain for the probe can otherwise invalidate the whole cache.
await mkdir(join(testDir, "rust"), { recursive: true });
try {
  await copyFile(join(root, "desktop/.nsh/rust/Cargo.lock"), join(testDir, "rust/Cargo.lock"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const scenario = join(testDir, "preview-memory.test.tsx");
const args = ["test", scenario, "--target", target, "--foreground"];
const actions = `
import { test, open } from "nsh/test";
test("preview releases native image memory", async () => {
  const app = await open("../App.tsx");
  await app.setViewport(1120,800);
  await app.waitFor("latest-photo",{timeout:30000});
  await app.press("nav-favorites");
  for (const date of ${JSON.stringify(dates)}) {
    await app.press("photo-"+date);
    await app.waitFor("preview-original", {timeout:15000});
    await new Promise(resolve=>setTimeout(resolve,350));
    await app.waitFor("preview-loading", {state:"gone", timeout:30000});
    if (app.layout("retry-preview")) throw Error("Missing preview for "+date);
    await app.press("close-preview");
    await app.waitFor("close-preview",{state:"gone"});
    await new Promise(resolve=>setTimeout(resolve,650));
  }
}, 140000);`;
await writeFile(scenario, actions);
const result = spawnSync(process.env.NSH_BIN || "nsh", args, {
  cwd: nativeTestDirectory(dir, target),
  encoding: "utf8",
  // Cold builds of the private Rust host can exceed five minutes on MSVC.
  // The UI test still has its own 140 s deadline and per-image timeouts.
  timeout: 1200000,
  env: {
    ...process.env,
    BING_WALLPAPER_NATIVE_UI: "1",
    CARGO_TARGET_DIR: resolve(process.env.CARGO_TARGET_DIR || join(root, "target/nsh-cargo")),
    BING_WALLPAPER_TEST_PROFILE: join(dir, "profile"),
  },
});
const trace = result.stdout + "\n" + result.stderr;
await writeFile(join(dir, "native.log"), trace);
if (result.error) throw result.error;
assert.equal(result.status, 0, trace);
const audit = await readFile(join(dir, "profile/budget.txt"), "utf8");
const samples = [...audit.matchAll(/(\d+) (\d+)/g)].map(([, before, after]) => ({
  before: Number(before),
  after: Number(after),
}));
await writeFile(join(dir, "result.json"), JSON.stringify({ dates, samples }, null, 2));
assert.ok(samples.length >= dates.length, "Native cache samples missing. See " + join(dir, "native.log"));
assert.ok(
  samples.filter((s) => s.before > s.after).length >= dates.length,
  "Decoded bytes were not released for every preview. See " + dir,
);
console.log(JSON.stringify({ dir, samples }));
