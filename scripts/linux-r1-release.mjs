// Promotion receipt and transport for this packaging revision, kept on its deployment tag.
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, verify } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { signManifest } from './sign-desktop-release.mjs';

const gh = 'https://api.github.com/repos/pandaligx/bing-wallpaper-lib';
const gc = 'https://api.gitcode.com/api/v5/repos/gcw_qWIjmve7/bing-wallpaper-lib';
const tag = 'v0.3.3';
const testedName = 'BingWallpaperLib-0.3.3-1-latest-x86_64.AppImage';
const canonical = 'BingWallpaperLib-v0.3.3-linux-x86_64.AppImage';
const alias = 'BingWallpaperLib-latest-x86_64.AppImage';
const manifestName = 'signed-release.json';
const testedHash = '11b2d591607dcbbf4f45eef0c6e20f91a5d037091da2c07e933a7c05c87c453d';
const previousHash = '99d1db4dbf143bc4cff1d2f7c710df76d8031993afbb3c69fd8bf20c304ba51e';
const envelopeHash = '24fc76ad8b3a4baf6a52ec720b0206114be8eec4ea324816a93956a67aafd7a7';
const x = 'EXFTOi-GqajXnKLxspWSHDoKDp0JzNiOCxB0bnBhAIc';
const pub = createPublicKey({format:'jwk', key:{kty:'OKP',crv:'Ed25519',x}});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const original = await readFile(new URL('./linux-r1-original-manifest.json', import.meta.url));
assert.equal(sha(original), envelopeHash);
function decode(envelope) {
  const {payload, signature} = JSON.parse(envelope);
  const body = Buffer.from(payload, 'base64');
  assert(verify(null, body, pub, Buffer.from(signature, 'base64')));
  return JSON.parse(body);
}
const next = decode(original);
const linux = next.artifacts.find(a => a.os === 'linux');
assert.equal(linux.filename, canonical);
assert.equal(linux.bytes, 54692344);
assert.equal(linux.sha256, previousHash);
linux.sha256 = testedHash;
const output = process.env.RUNNER_TEMP + '/signed-linux-r1.json';
if (process.argv[2] === 'sign') {
  const key = createPrivateKey(process.env.SIGNING_KEY);
  assert.equal(createPublicKey(key).export({format:'jwk'}).x, x);
  await writeFile(output, JSON.stringify(signManifest(next, key)) + '\n');
  process.exit(0);
}

const envelope = await readFile(output);
assert.deepEqual(decode(envelope), next);
const targetManifest = sha(envelope);
const sites = [
  {name:'GitCode', base:gc, token:process.env.GITCODE_TOKEN, public:'https://gitcode.com/gcw_qWIjmve7/bing-wallpaper-lib/releases/download/' + tag + '/'},
  {name:'GitHub', base:gh, token:process.env.GH_TOKEN, public:'https://github.com/pandaligx/bing-wallpaper-lib/releases/download/' + tag + '/'},
];
const [, hub] = sites;
async function checked(url, init = {}) {
  const response = await fetch(url, {signal:AbortSignal.timeout(180000), ...init});
  if (!response.ok) {
    await response.body?.cancel();
    throw Error(new URL(url).hostname + ' HTTP ' + response.status);
  }
  return response;
}
async function api(site, path, method = 'GET') {
  assert(site.token);
  return checked(site.base + path, {method, headers:{Authorization:'Bearer ' + site.token}, redirect:'error'});
}
async function release(site) {
  const value = await (await api(site, '/releases/tags/' + tag + '?r=' + Date.now())).json();
  assert.equal(value.tag_name, tag);
  assert(!value.draft && !value.prerelease && !value.immutable);
  return value;
}
function asset(release, name) {
  const found = release.assets.filter(a => a.name === name);
  assert(found.length <= 1, 'Duplicate ' + name);
  if (found.length) assert(Number.isSafeInteger(found[0].id) && found[0].id > 0);
  return found[0];
}
async function download(site, name, fresh = false) {
  const url = site.public + name + (fresh && site === hub ? '?r=' + Date.now() : '');
  return Buffer.from(await (await checked(url)).arrayBuffer());
}
const input = await download(hub, testedName);
assert.equal(input.length, linux.bytes);
assert.equal(sha(input), testedHash);
async function upload(site, release, name, body) {
  let url, headers, method;
  if (site === hub) {
    url = 'https://uploads.github.com/repos/pandaligx/bing-wallpaper-lib/releases/' + release.id + '/assets?name=' + encodeURIComponent(name);
    headers = {Authorization:'Bearer ' + site.token, 'Content-Type':'application/octet-stream'};
    method = 'POST';
  } else {
    const signed = await (await api(site, '/releases/' + tag + '/upload_url?file_name=' + encodeURIComponent(name))).json();
    url = new URL(signed.url);
    assert(url.protocol === 'https:' && !url.username && !url.password);
    headers = signed.headers;
    method = 'PUT';
  }
  await (await checked(url, {method, headers:{...headers,'Content-Length':String(body.length)}, body, redirect:'error'})).body?.cancel();
}
async function remove(site, id) {
  const path = site === hub ? '/releases/assets/' + id : '/releases/' + tag + '/attach_files/' + id;
  await (await api(site, path, 'DELETE')).body?.cancel();
}
async function ensure(site, name, desired, allowed) {
  const want = sha(desired);
  const info = await release(site);
  const row = asset(info, name);
  let previous;
  if (row) {
    previous = await download(site, name, true);
    if (sha(previous) === want) return;
    assert.equal(sha(previous), allowed, 'Unexpected public bytes for ' + name);
    await remove(site, row.id);
  }
  try {
    await upload(site, info, name, desired);
    for (let n = 0; n < 12; n++) {
      try {
        if (asset(await release(site), name) && sha(await download(site,name,true)) === want) {
          console.log(site.name, name, want);
          return;
        }
      } catch { /* The public listing can lag behind the upload. */ }
      await delay(5000);
    }
    throw Error(site.name + ' public verification failed for ' + name);
  } catch (error) {
    const current = asset(await release(site), name);
    if (!current && previous) await upload(site, info, name, previous);
    throw error;
  }
}
if (process.argv[2] !== 'publish') throw Error('Expected sign or publish');
// Check both signed production manifests before changing a release.
for (const site of sites) {
  const existing = await download(site, manifestName, true);
  decode(existing);
  assert([envelopeHash, targetManifest].includes(sha(existing)));
  const info = await release(site);
  const windows = next.artifacts.find(a => a.os === 'windows');
  assert(asset(info,windows.filename));
  assert.equal(sha(await download(site,windows.filename)),windows.sha256);
}
for (const site of sites) {
  await ensure(site, testedName, input, null);
  await ensure(site, alias, input, previousHash);
  const backup = await download(site, canonical, true);
  try {
    await ensure(site, canonical, input, previousHash);
    await ensure(site, manifestName, envelope, envelopeHash);
  } catch (error) {
    if (sha(backup) === previousHash && sha(await download(site, manifestName, true)) === envelopeHash) {
      await ensure(site, canonical, backup, testedHash);
    }
    throw error;
  }
}
console.log('Verified signed manifest SHA-256', targetManifest);
