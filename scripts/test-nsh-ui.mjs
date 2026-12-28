// NSH loads the real Rust module for any method that a UI test doesn't mock.
// Give each suite a new profile, including its diagnostics and download history.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("../desktop/", import.meta.url));
for (const suite of ["App.test.tsx", "Settings.headless.test.tsx", "Archive.headless.test.tsx", "Search.headless.test.tsx", "Downloads.headless.test.tsx", "Motion.headless.test.tsx"]) {
  const profile = mkdtempSync(join(tmpdir(), "bing-ui-"));
  try {
    const result = spawnSync(process.env.NSH_BIN || "nsh", ["test", suite], {
      cwd: desktop, stdio: "inherit", env: { ...process.env, BING_WALLPAPER_NATIVE_UI: "1", BING_WALLPAPER_TEST_PROFILE: profile },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) { process.exitCode = result.status ?? 1; break; }
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}
