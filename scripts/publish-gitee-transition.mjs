import { openAsBlob } from "node:fs";
import { join } from "node:path";
import { fingerprint, makeManifest } from "./sign-desktop-release.mjs";

const tag = "v0.3.0";
const root = process.argv[2];
const token = process.env.GITEE_TOKEN;
if (!root || !token || !/^refs\/tags\/v0\.3\.0(?:-publish\.[1-9]\d*)?$/.test(process.env.GITHUB_REF || "")) {
  throw Error("The Gitee transition requires the approved v0.3.0 release job");
}
const manifest = await makeManifest(root, "0.3.0");
const repo = "https://gitee.com/pandaligx/bing-wallpaper-lib";
const api = "https://gitee.com/api/v5/repos/pandaligx/bing-wallpaper-lib/releases";
const byTag = api + "/tags/" + tag;
async function checked(response, operation) {
  if (!response.ok) throw Error(operation + " returned HTTP " + response.status);
  return response;
}
let response = await fetch(byTag);
if (response.status === 404) {
  await response.body?.cancel();
  response = await fetch(api, { method: "POST", redirect: "error", body: new URLSearchParams({
    access_token: token, tag_name: tag, target_commitish: process.env.RELEASE_SHA || process.env.GITHUB_SHA,
    name: tag, prerelease: "false", body: manifest.notes.zh + "\n\n" + manifest.notes.en,
  }) });
}
const release = await (await checked(response, "Gitee release")).json();
if (release.tag_name !== tag || !Number.isSafeInteger(release.id)) throw Error("Unexpected Gitee release");
for (const file of manifest.artifacts) {
  if (!release.assets?.some((asset) => asset.name === file.filename)) {
    const body = new FormData();
    body.set("access_token", token);
    body.set("file", await openAsBlob(join(root, file.filename)), file.filename);
    const uploaded = await checked(await fetch(api + "/" + release.id + "/attach_files", {
      method: "POST", body, redirect: "error",
    }), "Gitee upload of " + file.filename);
    await uploaded.body?.cancel();
  }
  const downloaded = await checked(await fetch(repo + "/releases/download/" + tag + "/" + file.filename), file.filename);
  const actual = await fingerprint(downloaded.body, file.bytes);
  if (actual.bytes !== file.bytes || actual.sha256 !== file.sha256) {
    throw Error("Gitee public download differs from the signed release: " + file.filename);
  }
  console.log("Verified public Gitee attachment", file.filename, actual.sha256);
}
