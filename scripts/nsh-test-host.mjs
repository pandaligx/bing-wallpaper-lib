import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Scope the shipping Direct2D patch to the generated test workspace. The
// standalone Rust extension is also built with --locked on Linux and macOS.
export function nativeTestDirectory(root, platform) {
  const desktop = join(root, "desktop");
  if (platform !== "windows") return desktop;
  const working = join(desktop, ".nsh");
  const config = join(working, ".cargo");
  mkdirSync(config, { recursive: true });
  const backend = join(root, "vendor", "nsh-platform-windows").replaceAll("\\", "/");
  const engine = join(root, "vendor", "nsh-engine").replaceAll("\\", "/");
  writeFileSync(join(config, "config.toml"),
    `[patch.crates-io]\nnsh-platform-windows = { path = ${JSON.stringify(backend)} }\nnsh-engine = { path = ${JSON.stringify(engine)} }\n`);
  return working;
}
