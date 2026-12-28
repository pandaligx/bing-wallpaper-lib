// Keep attribution inside each distributed bundle, including a standalone EXE.
import { appendFile, readFile, stat } from "node:fs/promises";
import { deflateSync } from "node:zlib";
import assert from "node:assert/strict";

const dir = new URL("../../desktop/ext/wallpaper-native/.glass/", import.meta.url);
const library = await readFile("LICENSE.liquid-glass", "utf8");
const packages = await readFile(new URL("licenses.md",dir),"utf8");
for(const name of ["react", "lucide-react", "@ui-sdk"]){
  assert.ok(packages.includes(name), "License metadata missing for " + name);
}
const material = await readFile("src/components/liquid-glass/glass-surface.tsx", "utf8");
const license = material.match(/\/\/   MIT License[\s\S]+?IN THE SOFTWARE\./)?.[0];
assert.ok(license, "Missing material license");
const notices = [
  "Liquid Glass", library, "Liquid Glass material", license.replace(/^\/\/ {0,3}/gm,""),
  "Wave model and renderer", library.replace(/^Copyright .+$/m,"Copyright (c) 2026 Jakub Antalik."),
  packages
].join("\n\n");
await appendFile(new URL("surface.js",dir), "\n/*!\n" + notices.replaceAll("*/", "* /") + "\n*/\n");
let total = 0;
for (const name of ["index.html","surface.css","surface.js"]){
  const url = new URL(name,dir);
  assert.ok((await stat(url)).size > 0, name);
  total += deflateSync(await readFile(url), {level:8}).byteLength;
}
console.log("Compressed UI with notices: " + total + " bytes (zlib)");
