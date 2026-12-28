import { effect, signal } from "nsh";
import { Library, Motion } from "wallpaper-native";
import { FileDialog } from "nsh/desktop";
import { applied, notify, reportError, t } from "./preferences";

export interface VideoCard {
  slug: string;
  title: string;
  cover: string;
  badge: string;
  stamp?: string;
  posterUri?: string;
  localKey: string;
}
export interface Topic { key: string; title: string; children: Topic[] }
export interface VideoPage {
  items: VideoCard[];
  groups: Topic[];
  more: boolean;
  total: number | null;
  directorySize?: number;
  stale: boolean;
}
export interface Track { format: string; width: number; height: number; size: string }
export interface Clip {
  card: VideoCard;
  id: number;
  tracks: Track[];
  topics: string[];
}
interface DesktopState {
  available: boolean;
  system?: boolean;
  installed?: boolean;
  restorePending?: boolean;
  installable?: boolean;
  packageBytes?: number;
  individual: boolean;
  key?: string;
  title?: string;
  display?: string;
  paused?: boolean;
  idle?: boolean;
}

export const player = signal<DesktopState>({ available: false, individual: false });
export const playerBusy = signal(false);
export const viewer = signal<VideoCard | null>(null);
export const directorySize = signal<number | undefined>(undefined);
export const videoCount = signal<number | null>(null);
export const motionHidden = signal(false);
export const imagesSuspended = signal(false);
export const imported = signal<VideoCard | null>(null);
export const importing = signal(false);
export const inventory = signal({ local: 0, saved: 0 });
let inventoryTurn = 0;
export async function refreshInventory() {
  if (!Motion?.inventory) return;
  const turn = ++inventoryTurn;
  const raw = await Motion.inventory();
  if (!raw || turn !== inventoryTurn) return;
  const { local, saved, directory } = JSON.parse(raw);
  inventory.set({ local, saved });
  if (directory && !directorySize()) directorySize.set(directory);
}
export async function refreshDirectory() {
  if (!Motion?.directorySize) return;
  try {
    const count = await Motion.directorySize();
    if (count > 0) directorySize.set(count);
  } catch { /* Keep the last desktop count when offline. */ }
}
export const localVersion = signal(0);
export const savedVersion = signal(0);
export const videoKey = (clip: Clip, track: Track) => clip.id === 0 ? clip.card.localKey : "motion:" + clip.id + ":" + track.format + ":" + clip.card.slug;
export const cardId = (item: VideoCard) => item.localKey || item.slug;
export const pixels = (track: Pick<Track,"width"|"height">) => track.width + "×" + track.height;

let serial = 0;
export function nextRequest() {
  serial = (serial + 1) % 0x7fffffff || 1;
  return serial;
}
// The OS may reject a child surface before a single frame reaches the
// decoder. Check the whole cause chain before offering a playback download.
const desktopFailure = /motion\.(display|shell|surface|alpha|layer)\b/;
export function friendly(error: unknown) {
  const detail = String(error);
  if (desktopFailure.test(detail)) return t("The selected desktop is unavailable");
  if (/motion\.(decode|media|runtime)|0xc00d/i.test(detail)) return t("Cannot play this video. Try another resolution.");
  if (/motion\.missingLocal|motion\.missing\b|motion\.changed/.test(detail)) return t("File unavailable or changed");
  if (detail.includes("motion.tooLarge")) return t("Choose a video up to 1 GiB");
  if (detail.includes("motion.folder")) return t("Cannot open folder");
  if (detail.includes("motion.replaced")) return t("Desktop selection changed");
  if (/motion\.denied/.test(detail)) return t("MotionBGS denied access to this video");
  if (/motion\.(cover|noPreview|closed)/.test(detail)) return t("Preview unavailable");
  if (/motion\.(noMedia|dimensions|invalid|mismatch|mp4|format)/.test(detail)) return t("No compatible desktop video");
  if (/motion\.(throttled|limited|rateLimit)|429/i.test(detail)) return t("Too many requests. Try again later.");
  if (/network|connect|DNS|timeout|timed out|motion\.(route|http|network|request)/i.test(detail)) return t("Cannot reach MotionBGS");
  return detail.replace(/^(?:Error: )+/, "").slice(0, 190);
}
export function motionError(error: unknown, retry?: () => void) {
  const label = friendly(error);
  if (!label.includes(String(error))) void Promise.resolve(Library.logError("MotionBGS · " + String(error))).catch(() => {});
  reportError(label, retry);
}
export async function revealVideo(key: string) {
  try { await Motion.reveal(key); }
  catch (error) { motionError(error, () => void Library.openLocation("folder").catch(reportError)); }
}

export async function importVideos(openLocal: () => boolean, dropped?: string[]) {
  if (importing()) return;
  importing.set(true);
  try {
    const paths = dropped ?? await FileDialog.openFiles({ title: t("Import videos"),
      filters: [{ name: "MP4 · M4V · MOV", extensions: ["mp4","m4v","mov"] }] });
    if (!paths.length) return;
    const completed = new Map<string,VideoCard>();
    const failures: string[] = [];
    for (const path of new Set(paths)) {
      try {
        const item = JSON.parse(await Motion.importVideo(path)) as VideoCard;
        completed.set(item.localKey,item);
      } catch (reason) {
        failures.push((path.split(/[\\/]/).pop() ?? "") + " · " + (/motion\.(invalidVideo|format)/.test(String(reason)) ? t("Choose a landscape MP4, MOV or M4V") : friendly(reason)));
      }
    }
    if (completed.size) {
      const preview = openLocal() && paths.length === 1;
      imported.set(preview ? [...completed.values()][0] : null);
      localVersion.update(v => v+1);
      if (!failures.length && paths.length > 1) notify(t("Imported") + " · " + completed.size);
    }
    if (failures.length) reportError(t("Import failed") + " · " + failures.length + " · " + failures[0]);
  } catch (e) { motionError(e); }
  finally { importing.set(false); }
}
export async function setLocalVideo(key:string, display?:string) {
  if (playerBusy()) return;
  const play = async () => {
    await applyVideo(key,display);
    applied.set(true);
    notify(t("Applied"));
  };
  try { await play(); }
  catch (error) {
    if (!offerPlayer(error, {reason:"desktop",resume:play})) motionError(error, () => void play().catch(motionError));
  }
}

let pending = 0;
export async function refreshPlayer() {
  const revision = ++pending;
  const json = await Motion.state();
  if (json && revision === pending) {
    const next = JSON.parse(json) as DesktopState;
    if (JSON.stringify(player()) !== json) player.set(next);
  }
}
export async function initPlayer() {
  // Existing users with no video selection do not make any network requests.
  if (!Motion?.state) return;
  try {
    if (await Motion.restore()) await refreshPlayer();
  } catch (error) {
    await refreshPlayer();
    if (!offerPlayer(error, {reason:"desktop",resume:initPlayer})) motionError(error, () => void initPlayer());
  }
}
export function watchPlayer() {
  effect(() => {
    if (!player().key || motionHidden()) return;
    const timer = setInterval(() => { void refreshPlayer().catch(motionError); }, 2800);
    return () => clearInterval(timer);
  });
}
export async function controlPlayer(stop: boolean) {
  if (playerBusy()) return;
  playerBusy.set(true);
  try {
    if (stop) await Motion.stop();
    else if (player().restorePending) await initPlayer();
    else await Motion.pause(!player().paused);
    await refreshPlayer();
  } catch (error) {
    motionError(error);
  } finally {
    playerBusy.set(false);
  }
}
export async function applyVideo(key: string, display?: string) {
  playerBusy.set(true);
  try {
    await Motion.apply(key, display);
    await refreshPlayer();
  } finally {
    playerBusy.set(false);
  }
}

// A single explicit click covers acquisition, verification and retry. Keep a
// failed apply separate from the completed file, so retry never re-downloads it.
interface Repair {
  reason: "preview" | "desktop";
  resume: () => Promise<void> | void;
}
type Waiting = Pick<Repair, "reason"> & Partial<Record<Repair["reason"], Repair["resume"]>>;
export const repair = signal<Waiting | null>(null);
export const installing = signal(false);
export const installPercent = signal(0);
export const installFailure = signal("");

export function offerPlayer(error: unknown, request: Repair) {
  const detail = String(error);
  if (desktopFailure.test(detail) || !/motion\.(media|decode)\b/.test(detail) || !player().installable || player().installed) return false;
  // An apply can finish while a preview is already waiting. Keep both intents
  // and never silently replace the action shown in the installation prompt.
  const active = repair();
  if (!active) installFailure.set("");
  repair.set({ ...active, [request.reason]:request.resume, reason:active?.reason ?? request.reason });
  return true;
}
export function dismissRepair() {
  if (!installing()) {
    repair.set(null);
    installFailure.set("");
  }
}
export async function installPlayer() {
  if (!repair() || installing()) return;
  installing.set(true);
  installFailure.set("");
  installPercent.set(0);
  const progress = setInterval(() => installPercent.set(Motion.installProgress()), 180);
  try {
    await Motion.installPlayer();
    await refreshPlayer();
  } catch (err) {
    const detail = String(err);
    installFailure.set(t(/runtimeDigest|runtimeRange|runtimeEntry|runtimeSize/.test(detail)
      ? "Component verification failed" : /runtimeLoad|runtimeAbi/.test(detail)
      ? "Cannot start the playback component" : "Component installation failed"));
    void Promise.resolve(Library.logError("MotionCodec · " + detail)).catch(() => {});
    return;
  } finally {
    clearInterval(progress);
    installing.set(false);
  }
  const request = repair();
  repair.set(null);
  for (const resume of [request?.desktop, request?.preview]) {
    try { await resume?.(); } catch (err) { motionError(err); }
  }
}
