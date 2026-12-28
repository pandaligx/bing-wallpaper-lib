import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const { commit, directory, sha256 } = JSON.parse(await readFile("upstream.json", "utf8"));
const files = await readdir(directory, { recursive: true, withFileTypes: true });
assert.equal(files.filter(f => f.isFile()).length, Object.keys(sha256).length);
for (const [name, checksum] of Object.entries(sha256)) {
  assert.equal(createHash("sha256").update(await readFile(join(directory, name))).digest("hex"), checksum, name);
}
console.log(`Liquid Glass ${commit}: ${Object.keys(sha256).length} original files verified`);
