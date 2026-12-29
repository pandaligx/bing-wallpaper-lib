// Generated NSH workspaces don't inherit [patch] from a path dependency.
// Check the actual executables, including the separate AppImage task.
// https://sqlite.org/releaselog/3_51_3.html
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const expected = "2026-03-13 10:38:09 737ae4a34738ffa0c3ff7f9bb18df914dd1cad163f28fd6b6e114a344fe6d618";
const affected = "2025-11-28 17:28:25 281fc0e9afc38674b9b0991943b9e9d1e64c6cbdb133d35f6f5c87ff6af38a88";
const files = process.argv.slice(2);
if (!files.length) throw new Error("Specify the desktop executable(s) to check");
for (const file of files) {
  const image = readFileSync(file);
  if (image.includes(affected) || !image.includes(expected) || !image.includes("3.51.3\0")) {
    throw new Error(`${basename(file)} does not contain the pinned SQLite 3.51.3 build`);
  }
  console.log(`PASS: ${basename(file)} contains SQLite 3.51.3 (${expected})`);
}
