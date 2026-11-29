import { openAsBlob } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fingerprint, makeManifest } from "./sign-desktop-release.mjs";

const tag = "v0.3.0";
const root = process.argv[2];
const token = process.env.GITEE_TOKEN;
const replay = process.argv[3] === "--from-signed-release";
const platform = process.argv[4];
if (platform && (!replay || !["windows", "linux"].includes(platform))) throw Error("Invalid release platform");
const ref = process.env.GITHUB_REF || "";
const validRef = /^refs\/tags\/v0\.3\.0(?:-publish\.[1-9]\d*)?$/.test(ref);
if (!root || !token || !validRef) {
  throw Error("The Gitee transition requires the approved v0.3.0 release job");
}
let signedManifest;
if (replay) {
  const envelope = JSON.parse(await readFile(join(root, "signed-release.json"), "utf8"));
  const payload = Buffer.from(envelope.payload, "base64");
  const key = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: process.env.PUBLIC_KEY } });
  if (!verify(null, payload, key, Buffer.from(envelope.signature, "base64"))) throw Error("Invalid update signature");
  signedManifest = JSON.parse(payload);
  await writeFile(join(root, "release-notes.json"), JSON.stringify(signedManifest.notes), { flag: "wx" });
}
const manifest = await makeManifest(root, "0.3.0");
if (replay && !isDeepStrictEqual(manifest, signedManifest)) throw Error("Release files differ from the signed manifest");
const repo = "https://gitee.com/pandaligx/bing-wallpaper-lib";
const api = "https://gitee.com/api/v5/repos/pandaligx/bing-wallpaper-lib/releases";
const byTag = api + "/tags/" + tag;
async function checked(response, operation) {
  if (!response.ok) throw Error(operation + " returned HTTP " + response.status);
  return response;
}
const lookup = await fetch(byTag);
let release = null;
if (lookup.status === 404) await lookup.body?.cancel();
else release = await (await checked(lookup, "Read Gitee release")).json();
// Gitee also returns HTTP 200 with JSON null for a tag with no release.
if (release === null) {
  if (platform) throw Error("Create the Gitee transition release before a per-platform retry");
  const response = await fetch(api, { method: "POST", redirect: "error", body: new URLSearchParams({
    access_token: token, tag_name: tag, target_commitish: process.env.RELEASE_SHA || process.env.GITHUB_SHA,
    name: tag, prerelease: "false", body: [
      manifest.notes.zh,
      "这是 Gitee 的最后一个过渡版本。0.2.37 用户请先完全退出旧版（含托盘），再手动打开下方签名的 Windows exe。后续版本见 [GitCode](https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases) 或 [GitHub](https://github.com/pandaligx/bing-wallpaper-lib/releases)。",
      manifest.notes.en,
      "This is the final release on Gitee. Exit 0.2.37 from the tray and open the new signed Windows executable once. Future releases are available on GitCode and GitHub.",
    ].join("\n\n"),
  }) });
  release = await (await checked(response, "Create Gitee release")).json();
}
if (release.tag_name !== tag || !Number.isSafeInteger(release.id)) throw Error("Unexpected Gitee release");
for (const file of manifest.artifacts.filter(item => !platform || item.os === platform)) {
  if (!release.assets?.some((asset) => asset.name === file.filename)) {
    const endpoint = api + "/" + release.id + "/attach_files";
    console.log("Uploading", file.filename, file.bytes, "bytes to Gitee");
    if (platform) {
      // Stream both form parts with curl. The publishing credential is supplied on stdin.
      const result = spawnSync(process.platform === "win32" ? "curl.exe" : "curl", [
        "--silent", "--show-error", "--fail", "--ipv4", "--connect-timeout", "25",
        "--speed-limit", "4096", "--speed-time", "90", "--max-time", "3000",
        "--header", "Expect:", "--form", "access_token=<-", "--form", "file=@" + join(root, file.filename),
        "--output", process.platform === "win32" ? "NUL" : "/dev/null",
        "--write-out", "HTTP %{http_code}, %{size_upload} bytes, %{speed_upload} bytes/s\n", endpoint,
      ], { input: token, stdio: ["pipe", "inherit", "inherit"] });
      if (result.error) throw result.error;
      if (result.status !== 0) throw Error("Gitee upload failed with curl exit " + result.status);
    } else {
      const body = new FormData();
      body.set("access_token", token);
      body.set("file", await openAsBlob(join(root, file.filename)), file.filename);
      const uploaded = await checked(await fetch(endpoint, { method: "POST", body, redirect: "error" }), "Gitee upload of " + file.filename);
      await uploaded.body?.cancel();
    }
  }
  const downloaded = await checked(await fetch(repo + "/releases/download/" + tag + "/" + file.filename), file.filename);
  const actual = await fingerprint(downloaded.body, file.bytes);
  if (actual.bytes !== file.bytes || actual.sha256 !== file.sha256) {
    throw Error("Gitee public download differs from the signed release: " + file.filename);
  }
  console.log("Verified public Gitee attachment", file.filename, actual.sha256);
}
