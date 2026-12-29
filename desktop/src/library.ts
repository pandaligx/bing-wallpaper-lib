import type { Photo, Update, Job, Transfer } from "./contracts";
export type { Photo, Update, Job, Transfer } from "./contracts";
import { computed, linkedSignal, signal } from "nsh";
import { Library, Motion } from "wallpaper-native";
import { applyVideo, offerPlayer, friendly, localVideoKeys, localVersion, motionError, motionHidden, player, refreshPlayer } from "./motion";
import { selectDesktop } from "./desktopSelection";
import { Application } from "nsh/desktop";
import { applied, isError, notify, reportError, t } from "./preferences";
export { status } from "./preferences";

export const photoKey = (photo: Photo) => photo.id ?? photo.date;
export const collection = signal<"bing" | "spotlight">("bing");
export const catalog = signal<Photo[]>([]);
export const photos = computed(() => catalog().filter(p => collection() === (p.id ? "spotlight" : "bing")));
interface LocalListing { folder: string; names: string[]; revisions?: Record<string,string> }
export interface LocalDeletion { folder: string; names: string[]; revisions: Record<string,string> }
const listing = signal<LocalListing>({ folder: "", names: [] });
export const localFolder = computed(() => listing().folder);
const removing = signal<ReadonlySet<string>>(new Set());
const fileKey = (folder: string, name: string) => folder + "\0" + name;
export const localFiles = computed(() => {
  const { folder, names } = listing();
  const hidden = removing();
  return hidden.size ? names.filter(name => !hidden.has(fileKey(folder, name))) : names;
});
let scanVersion = 0;
export async function scanLocalFiles() {
  const version = ++scanVersion;
  const result: LocalListing = JSON.parse(await Library.localFiles());
  if (version === scanVersion) listing.set(result);
}
// Freeze the identity shown when the dialog opens, even if a scan finishes
// while it is on screen. The native side rejects missing and stale revisions.
export function localDeletion(names: string[]): LocalDeletion {
  const { folder, revisions } = listing();
  return { folder, names, revisions: Object.fromEntries(names.map(name => [name, revisions?.[name] ?? ""])) };
}
export async function deleteLocalFiles({folder, names, revisions}: LocalDeletion) {
  const keys = names.map(name => fileKey(folder, name));
  removing.update(current => new Set([...current, ...keys]));
  try {
    const result: { deleted: string[]; failed: { name: string; error: string }[] } =
      JSON.parse(await Library.deleteLocal(JSON.stringify(revisions), folder));
    // An older scan may have seen the files before unlink. Publish only the
    // successful deletions, then allow failed rows to reappear.
    ++scanVersion;
    const deleted = new Set(result.deleted);
    listing.update(list => list.folder === folder
      ? { ...list, names: list.names.filter(name => !deleted.has(name)) } : list);
    return result;
  } finally {
    removing.update(current => {
      const rest = new Set(current);
      for (const key of keys) rest.delete(key);
      return rest;
    });
    void scanLocalFiles().catch(reportError);
  }
}
export const saved = signal<string[]>([]);
export const selected = signal<Photo | null>(null);
export const source = signal("");
export const sourcePreference = signal("auto");
export const page = signal<"home" | "motion" | "month" | "favorites" | "local" | "downloads" | "settings">("home");
export type MediaKind = "images" | "videos";
export const mediaKind = signal<MediaKind>("images");
export const videoPage = computed(() => page() === "motion" ||
  ((page() === "favorites" || page() === "local") && mediaKind() === "videos"));
export const month = signal("");
export const entries = computed(() => {
  if (page() === "month") return photos().filter((p) => p.date.startsWith(month()));
  if (page() === "favorites") {
    const dates = new Set(saved());
    return catalog().filter((p) => dates.has(photoKey(p))).sort((a, b) => b.date.localeCompare(a.date));
  }
  return photos();
});
export const update = signal<Update | null>(null);
export const checking = signal(false);
export const downloadingUpdate = signal(false);
let pendingUpdate: Promise<void> | undefined;
export async function checkUpdate(download = false, automatic = false) {
  const provider = source();
  if (!provider) return;
  if (pendingUpdate) {
    await pendingUpdate;
    if (source() !== provider) return;
    if (update()?.state === "staged") return;
  }
  if (checking()) return;
  pendingUpdate = queryUpdate(provider, download, automatic);
  try {
    await pendingUpdate;
  } finally {
    pendingUpdate = undefined;
  }
}
async function queryUpdate(provider: string, download: boolean, automatic: boolean) {
  checking.set(true);
  downloadingUpdate.set(download);
  try {
    const result: Update | { state: "deferred"; retryAt: number } = JSON.parse(await Library.checkUpdate(download));
    if (source() !== provider) return;
    if (result.state === "deferred") {
      if (!automatic) notify(provider + " · " + t("Retry after") + " " + new Date(result.retryAt * 1000).toLocaleTimeString());
      return;
    }
    if (result.state === "current") {
      update.set(null);
      if (!automatic) notify(t("Already up to date") + " · " + provider);
    } else if (
      result.state === "staged" ||
      update()?.state !== "staged" ||
      update()?.version !== result.version
    )
      update.set(result);
  } catch (error) {
    if (source() === provider && (!automatic || download)) {
      reportError(error, () => void checkUpdate(download));
    }
  } finally {
    downloadingUpdate.set(false);
    checking.set(false);
  }
}
export async function installUpdate() {
  const item = update();
  if (!item?.version || item.state !== "staged" || checking()) return;
  checking.set(true);
  try {
    await Library.installUpdate(item.version);
    Application.quit();
  } catch (error) {
    reportError(error);
    update.set(null);
  } finally {
    checking.set(false);
  }
}
export const active = signal<string[]>([]);
export const transfers = linkedSignal<Transfer[]>(() => {
  void active();
  void downloadingUpdate();
  return [];
});

export function pollTransfers() {
  const dates = active();
  const updating = downloadingUpdate();
  if (!dates.length && !updating) return;
  try {
    const samples: Transfer[] = JSON.parse(Library.progress());
    transfers.set(samples.filter((row) => row.update ? updating : dates.includes(row.date)));
  } catch (error) {
    reportError(error);
  }
}
let lastCatalogRevision: number | undefined;
export async function loadCatalog() {
  // Rust keeps syncing to disk in the tray. Only the initial load is needed
  // for startup readiness. On restore, read just the newest native revision.
  const suspended = () => lastCatalogRevision !== undefined && motionHidden();
  if (suspended()) return;
  const revision = Library.catalogRevision();
  if (revision === lastCatalogRevision) return;
  const raw = await Library.catalog();
  // The window may have been hidden again while the native read was pending.
  if (suspended() || (lastCatalogRevision !== undefined && revision <= lastCatalogRevision)) return;
  const next: Photo[] = JSON.parse(raw);
  lastCatalogRevision = revision;
  catalog.set(next);
}
// Serialize both reads and toggles. A slow disk must neither stall scrolling
// nor let an earlier load replace a later favorite or a rapid second press.
let favoriteQueue = Promise.resolve();
function syncFavorites(key?: string) {
  favoriteQueue = favoriteQueue.then(async () => {
    const raw = key ? await Library.favorite(key) : await Library.favorites();
    saved.set(JSON.parse(raw));
  }).catch((error) => reportError(error));
  return favoriteQueue;
}
export async function load() {
  await loadCatalog();
  await syncFavorites();
  source.set(Library.source());
  sourcePreference.set(Library.regionPreference());
}
let refreshing = false;
export async function refresh() {
  if (refreshing) return;
  const requested = source();
  function warn(error: unknown) {
    if (requested !== source()) return;
    // A failed refresh can contain several full request URLs. Keep the detail
    // in Diagnostics and preserve local file errors that need action.
    const summary = /https?:\/\/|error sending request|operation timed out/i.test(String(error))
      ? "Some wallpaper sources are unavailable" : undefined;
    reportError(error, () => void refresh(), summary);
  }
  refreshing = true;
  try {
    const warnings = await Library.refresh();
    await loadCatalog();
    if (warnings) warn(warnings);
  } catch (error) {
    warn(error);
  } finally {
    refreshing = false;
    if (source() && source() !== requested) void refresh();
  }
}
export function setSource(value: string) {
  try {
    Library.setSource(value);
    sourcePreference.set(value);
    notify("");
    source.set(Library.source());
    update.set(null);
    if (source()) void refresh();
  } catch (error) {
    reportError(error);
  }
}
export function favorite(photo: Photo) {
  void syncFavorites(photoKey(photo));
}

export const jobs = signal<Job[]>([]);
let workers = 0;
const pending: (Job & { selection?: ReturnType<typeof selectDesktop> })[] = [];
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;
let writing: Promise<void> | null = null;
let reading: Promise<void> | undefined;
let historyReady = false;
export function flushHistory(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  if (writing) return writing.then(() => dirty ? flushHistory() : undefined);
  writing = (async () => {
    // A cached original can finish before the initial history read. Always
    // serialize the merged list, even when the first write is a quit flush.
    // If the previous attempt failed (for example another process briefly
    // held the file), retry the read rather than replacing an unseen history.
    if (dirty && !historyReady) await restoreHistory();
    while (dirty) {
      dirty = false;
      const rows = jobs().map(({ photo, ...job }) => ({
        date: photoKey(photo), ...job,
        ...(photo.video ? { video: { title: photo.headline, width: photo.width, height: photo.height } } : {}),
      }));
      await Library.saveDownloadHistory(JSON.stringify(rows));
    }
  })()
    .catch((error) => {
      dirty = true;
      reportError(error, () => void flushHistory());
    })
    .finally(() => {
      writing = null;
    });
  return writing;
}
// A deleted row and its dialog are unmounted immediately. A timer owned by
// either can disappear along with them, so persist a removal before closing.
function commitRemoval() {
  dirty = true;
  return flushHistory();
}
function saveHistory() {
  dirty = true;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void flushHistory(), 400);
}
export function videoPhoto(id: string, title: string, width: number, height: number): Photo {
  return {
    id, video: true, headline: title, date: "MotionBGS · " + width + "×" + height,
    width, height, description: "MotionBGS", thumbnail: "", preview: "",
  };
}
type VideoRow = { title?: string; width: number; height: number };
function restoredVideo(key: string, row?: VideoRow): Photo | undefined {
  if (!row || !/^motion:[1-9][0-9]{0,8}:(?!m|[a-z0-9]*(?:gif|phone|mobile))[a-z0-9]{1,12}:[A-Za-z0-9_-]{1,220}$/.test(key)) return;
  if (!Number.isInteger(row.width) || !Number.isInteger(row.height)
      || row.width <= row.height || row.height < 32 || row.width > 16384 || row.width*row.height > 67108864) return;
  return videoPhoto(key, typeof row.title === "string" ? row.title.slice(0, 240) : "MotionBGS", row.width, row.height);
}
export function restoreHistory() {
  if (historyReady) return Promise.resolve();
  return reading ??= readHistory().then(() => { historyReady = true; })
    .finally(() => { reading = undefined; });
}
async function readHistory() {
  const data: unknown = JSON.parse(await Library.downloadHistory());
  if (!Array.isArray(data)) throw new Error("Invalid download history");
  const byDate = new Map(catalog().map((p) => [photoKey(p), p]));
  const existing = new Set(jobs().map((j) => photoKey(j.photo)));
  const restored: Job[] = [];
  for (const row of data) {
    if (!row || typeof row !== "object" || typeof row.date !== "string") continue;
    const { date, video, state, apply, monitor, error, path } = row;
    if (existing.has(date) ||
        !["Waiting","Active","Done","Skipped","Failed","Pause","Cancelled"].includes(state)) continue;
    const photo = byDate.get(date) ?? restoredVideo(date, video);
    if (photo) {
      restored.push({
        photo,
        state: state === "Waiting" || state === "Active" ? "Pause" : state,
        apply: apply === "lockScreen" && !photo.video ? "lockScreen" : apply === true,
        monitor: typeof monitor === "string" ? monitor : undefined,
        error: typeof error === "string" ? error : undefined,
        path: typeof path === "string" ? path : undefined,
      });
      existing.add(date);
    }
  }
  jobs.update((current) => [...current, ...restored]);
}
function change(date: string, patch: Partial<Job>) {
  jobs.update((list) => list.map((j) => (photoKey(j.photo) === date ? { ...j, ...patch } : j)));
  saveHistory();
}
async function worker() {
  workers++;
  try {
    while (pending.length) {
      const job = pending.shift()!;
      const date = photoKey(job.photo);
      change(date, { state: "Active" });
      active.update((dates) => [...dates, date]);
      let reserved = false;
      try {
        Library.beginDownload(date);
        reserved = true;
        const result = JSON.parse(
          job.photo.video ? await Motion.download(date)
          : job.apply === "lockScreen" ? await Library.downloadToLockScreen(date)
          : await Library.download(date, false),
        );
        change(date, { state: result.reused ? "Skipped" : "Done", path: result.path });
        const selection = job.selection;
        if (job.photo.video) {
          localVideoKeys.update(known => new Set(known).add(date));
          localVersion.update(v => v + 1);
          if (selection?.current()) {
            try {
              if (!await selection.run(id => applyVideo(date, id))) continue;
              applied.set(true);
              notify(t("Applied"));
            } catch (error) {
              if (!selection.current()) continue;
              // Keep a successful original even on a system with no HEVC decoder.
              const retry = async () => {
                if (!await selection.run(id => applyVideo(date, id))) return;
                change(date,{error:undefined});
                applied.set(true);
                notify(t("Applied"));
              };
              const message = friendly(error);
              change(date, { error: message });
              if (!offerPlayer(error, { reason:"desktop", resume:retry })) {
                motionError(error, () => void retry().catch(motionError));
              }
            }
          } else if (!job.apply && !pending.length && !isError()) notify(result.path);
        } else if (job.apply === "lockScreen") notify(t("Lock screen updated"));
        else if (selection) {
          try {
            if (!await selection.photo(result.name, result.folder)) continue;
            if (player().key || player().restorePending) void refreshPlayer().catch(motionError);
            applied.set(true);
            notify(t("Applied"));
          } catch (error) {
            // Applying the image can fail independently of a verified transfer.
            if (!selection.current()) continue;
            change(date, { error: String(error) });
            reportError(error);
          }
        } else if (!pending.length && !isError()) notify(result.path);
      } catch (err) {
        if (String(err).includes("queue:paused")) change(date, { state: "Pause" });
        else if (String(err).includes("queue:cancelled")) change(date, { state: "Cancelled" });
        else {
          change(date, { state: "Failed", error: job.photo.video ? friendly(err) : String(err) });
          if (job.photo.video) motionError(err);
          else reportError(err);
        }
      } finally {
        if (reserved) Library.finishDownload(date);
        active.update((dates) => dates.filter((d) => d !== date));
      }
    }
  } finally {
    workers--;
    if (workers === 0) void scanLocalFiles().catch(reportError);
  }
}
export function enqueue(items: Photo[], apply: Job["apply"] = false, monitor?: string) {
  enqueueRequests(items.map(photo => ({photo,apply,monitor})));
}
export function resumeVideos(items: Job[]) {
  enqueueRequests(items.filter(job => job.photo.video && job.state==="Pause"));
}
function enqueueRequests(requests: Pick<Job,"photo"|"apply"|"monitor">[]) {
  const busy = new Set(
    jobs()
      .filter((j) => j.state === "Active" || j.state === "Waiting")
      .map((j) => photoKey(j.photo)),
  );
  // The file can be Done while a pending desktop apply still owns its key.
  for (const key of active()) busy.add(key);
  const add: Job[] = [];
  for (const {photo, apply, monitor} of requests)
    if (!busy.has(photoKey(photo)) && !stopping.has(photoKey(photo))) {
      busy.add(photoKey(photo));
      add.push({ photo, apply, monitor, state: "Waiting" });
    }
  if (!add.length) return;
  if (add.some(job => job.apply===true)) applied.set(false);
  notify("");
  const added = new Set(add.map((j) => photoKey(j.photo)));
  jobs.update((list) => [...add, ...list.filter((j) => !added.has(photoKey(j.photo)))]);
  saveHistory();
  for (const job of add) {
    pending.push(job.apply === true
      ? { ...job, selection: selectDesktop(job.monitor, !!job.photo.video) }
      : job);
  }
  while (workers < 4 && pending.length) void worker();
}
const stopping = new Set<string>();
export async function stopJob(job: Job, cancel: boolean) {
  const date = photoKey(job.photo);
  if (stopping.has(date)) return;
  stopping.add(date);
  const index = pending.findIndex((queued) => photoKey(queued.photo) === date);
  if (index >= 0) {
    pending.splice(index, 1);
  }
  try {
    await Library.stopDownload(date, cancel);
    if (index >= 0 || job.state === "Pause") change(date, { state: cancel ? "Cancelled" : "Pause" });
  } catch (error) {
    if (index >= 0) change(date, { state: "Failed", error: String(error) });
    reportError(error);
  } finally {
    stopping.delete(date);
  }
}
export function pauseJobs(items: Job[]) {
  const dates = new Set(items.map((job) => photoKey(job.photo)));
  const waiting = new Set(pending.filter((job) => dates.has(photoKey(job.photo))).map((job) => photoKey(job.photo)));
  if (waiting.size) {
    const rest = pending.filter((job) => !waiting.has(photoKey(job.photo)));
    pending.splice(0, pending.length, ...rest);
    jobs.update((rows) =>
      rows.map((job) => (waiting.has(photoKey(job.photo)) ? { ...job, state: "Pause" } : job)),
    );
    saveHistory();
  }
  for (const job of items) if (active().includes(photoKey(job.photo))) void stopJob(job, false);
}
// Removing a file also retires its completed row. A queued retry, a paused
// transfer and a new download of the same key must keep their checkpoints.
export function forgetVideoDownload(key: string) {
  const before = jobs();
  const after = before.filter(job => !(job.photo.video && job.path && photoKey(job.photo) === key &&
    (job.state === "Done" || job.state === "Skipped")));
  if (before.length !== after.length) {
    jobs.set(after);
    return commitRemoval();
  }
}
export function removeJobs(dates: string[]) {
  const remove = new Set(dates);
  for (const job of jobs()) {
    const key = photoKey(job.photo);
    if (job.photo.video && remove.has(key) && !stopping.has(key) &&
        (job.state === "Pause" || job.state === "Failed")) {
      stopping.add(key);
      void Library.stopDownload(key, true).catch(motionError).finally(() => stopping.delete(key));
    }
  }
  jobs.update((rows) =>
    rows.filter(
      (job) =>
        !remove.has(photoKey(job.photo)) ||
        job.state === "Active" ||
        job.state === "Waiting" ||
        (stopping.has(photoKey(job.photo)) && !job.photo.video),
    ),
  );
  void commitRemoval();
}
export function download(photo: Photo, apply: Job["apply"], monitor?: string) {
  enqueue([photo], apply, monitor);
}
