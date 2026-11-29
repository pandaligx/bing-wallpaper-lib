import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { makeManifest, signManifest, verifyPublished } from "./sign-desktop-release.mjs";

test("both public copies must match the local bytes before signing", async () => {
  const body = Buffer.from("test release binary");
  const row = { filename: "BingWallpaperLib-v1.0.0-windows-x64.exe", bytes: body.length, sha256: createHash("sha256").update(body).digest("hex") };
  const manifest = { format: 1, version: "1.0.0", artifacts: [row] };
  function provider(bad, omit) {
    return async url => {
      const link = new URL(url);
      if (link.pathname.includes("/releases/tags/")) {
        const assets = [{ name: "Source code.zip", browser_download_url: "https://example.com/archive" }];
        if (!omit) assets.push({ name: row.filename, browser_download_url: "https://" + link.hostname + "/attachment" });
        return Response.json({ tag_name: "v1.0.0", assets });
      }
      return new Response(bad && link.hostname === "api.gitcode.com" ? Buffer.from("wrong") : body);
    };
  }
  await verifyPublished(manifest, provider(false, false));
  const rc = "v1.0.0-rc.1";
  const candidate = async (url, options) => {
    const response = await provider(false, false)(url, options);
    if (url.pathname.endsWith("/" + rc)) {
      const release = await response.json();
      return Response.json({...release, tag_name: rc, prerelease: true});
    }
    return response;
  };
  await verifyPublished(manifest, candidate, rc);
  await assert.rejects(verifyPublished(manifest, provider(false, false), rc), /publication channel/);
  await assert.rejects(verifyPublished(manifest, provider(true, false)), /different content/);
  await assert.rejects(verifyPublished(manifest, provider(false, true)), /exactly one/);
  await assert.rejects(verifyPublished(manifest, (url, options) => {
    if (url.pathname === "/attachment" && url.hostname === "api.gitcode.com") {
      return Response.redirect("https://github.com/attachment");
    }
    return provider(false, false)(url, options);
  }), /unexpected download origin/);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signed = signManifest(manifest, privateKey);
  const payload = Buffer.from(signed.payload, "base64"), signature = Buffer.from(signed.signature, "base64");
  assert(verify(null, payload, publicKey, signature));
  payload[0] ^= 1;
  assert(!verify(null, payload, publicKey, signature));
});

test("signs both regional release notes with the same artifact fingerprints", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "wallpaper-signed-notes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const suffix of ["windows-x64.exe", "linux-x86_64.AppImage"]) {
    await writeFile(join(dir, "BingWallpaperLib-v1.2.3-" + suffix), "fixture");
  }
  const file = join(dir, "release-notes.json");
  const notes = { zh: "修复缩略图", en: "Fix thumbnails" };
  await writeFile(file, JSON.stringify(notes));
  const manifest = await makeManifest(dir, "1.2.3");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const envelope = signManifest(manifest, privateKey);
  const payload = Buffer.from(envelope.payload, "base64");
  assert.deepEqual(JSON.parse(payload).notes, notes);
  assert.ok(verify(null, payload, publicKey, Buffer.from(envelope.signature, "base64")));
  await writeFile(file, JSON.stringify({ zh: notes.zh, en: " " }));
  await assert.rejects(makeManifest(dir, "1.2.3"), /release notes/);
});
