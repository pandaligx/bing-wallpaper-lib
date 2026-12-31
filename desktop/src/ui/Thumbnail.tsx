import { computed, effect, Image, linkedSignal, reduceMotion, View } from "nsh";
import { imagesSuspended, motionHidden } from "../motion";
import { Library } from "wallpaper-native";

// Preserve hot cards when scrolling back across the 120-image boundary.
const CARD_LIMIT = 120;
const visible = new Map<string, number>();
const recent = new Set<string>();
// The portable Windows host can discard one decoded source. Other hosts
// already have a byte-bounded native LRU. Clearing it when one card goes
// cold evicts the very rows needed on the next reversal.
let selective = true;
function releaseOne(url: string) {
  if (selective) selective = Library.releaseImage(url);
  return selective;
}
function trimThumbnails() {
  if (recent.size <= CARD_LIMIT) return;
  for (const url of recent) {
    if (visible.has(url)) continue;
    recent.delete(url);
    releaseOne(url);
    if (recent.size <= CARD_LIMIT) return;
  }
}
let previewTrim: ReturnType<typeof setTimeout> | undefined;
let previewGeneration = 0;
export function cancelPreviewTrim() {
  ++previewGeneration;
  clearTimeout(previewTrim);
  previewTrim = undefined;
}

// The hero, a card and a preview can share one decoded source. The Windows
// host removes *all* size variants, even those still leased by another Image.
function pin(url: string) {
  visible.set(url, (visible.get(url) ?? 0) + 1);
  return () => {
    const count = visible.get(url) ?? 1;
    if (count === 1) visible.delete(url);
    else visible.set(url, count - 1);
    trimThumbnails();
  };
}
const retiring = new Map<string, ReturnType<typeof setTimeout>>();
export function holdOriginal(url: string, owner: "hero" | "preview") {
  if (!url) return;
  const unpin = pin(url);
  const pending = retiring.get(url);
  if (pending !== undefined) {
    clearTimeout(pending);
    retiring.delete(url);
  }
  return () => {
    unpin();
    if (visible.has(url) || recent.has(url)) return;
    const generation = previewGeneration;
    // Unmount the Image before releasing it. A new owner in the same tick
    // cancels retirement, including when navigating back to this URI.
    retiring.set(url, setTimeout(() => {
      retiring.delete(url);
      if (visible.has(url) || recent.has(url) || imagesSuspended() || releaseOne(url)) return;
      // Portable hosts have an idle LRU. Never flush it for hero rotation.
      if (owner === "hero" || generation !== previewGeneration) return;
      clearTimeout(previewTrim);
      previewTrim = setTimeout(() => {
        if (generation === previewGeneration && !motionHidden() && !imagesSuspended()) Library.trimImages();
        previewTrim = undefined;
      }, 180);
    }, 0));
  };
}
// A virtual row can return several times per second. A decoded disk tile
// already in the LRU needs neither another base64 poster nor a Rust round trip.
// Keep only short file URIs, never a second copy of the image or its bytes.
const tiles = new Map<string, string>();
const requests = new Map<string, Promise<string>>();
export function forgetTiles() {
  cancelPreviewTrim();
  tiles.clear();
  for (const url of recent) if (!visible.has(url)) recent.delete(url);
}
export function requestTile(id: string): Promise<string> {
  const pending = requests.get(id);
  if (pending) return pending;
  const request = Promise.resolve(Library.spotlightThumbnail(id))
    .finally(() => requests.delete(id));
  requests.set(id, request);
  return request;
}

// Skip queued decodes when their virtual rows have already left the screen.
// Allow a short settling interval for verified offline tiles. A fast fling
// should not consume the mirror quota or outrun the newly visible page.
export function imageQueue(concurrency: number, inView?: (key: string) => boolean) {
  const pending: Array<{ load: () => Promise<void>; key: string }> = [];
  let loading = 0;
  function pump() {
    while (loading < concurrency && pending.length) {
      // The List mounts rows beyond the viewport. Re-evaluate priority as a
      // slot opens so a reversal can supersede work from the old direction.
      // Until the first viewability event, preserve the original row order.
      const index = inView ? pending.findIndex(item => inView(item.key)) : 0;
      const [next] = pending.splice(Math.max(0, index), 1);
      loading++;
      void next.load().finally(() => { loading--; pump(); });
    }
  }
  return (load: () => Promise<void>, key = "") => {
    const item = { load, key };
    pending.push(item);
    pump();
    return () => {
      const index = pending.indexOf(item);
      if (index >= 0) pending.splice(index, 1);
    };
  };
}
const enqueueTile = imageQueue(6);

// Warm only the nearest part of NSH's lookahead. New boundaries replace
// any work that has not started. A preview always gets network priority.
export function thumbnailLookahead() {
  let waiting: string[] = [];
  const loading = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  function fill() {
    while (waiting.length && loading.size < 2 && !motionHidden()) {
      const url = waiting.shift()!;
      if (recent.has(url) || loading.has(url)) continue;
      loading.add(url);
      void Image.prefetch(url).catch(() => {}).finally(() => {
        loading.delete(url);
        if (!timer) fill();
      });
    }
  }
  function cancel() {
    clearTimeout(timer);
    timer = undefined;
    waiting = [];
  }
  function warm(urls: string[]) {
    cancel();
    waiting = urls;
    timer = setTimeout(() => { timer = undefined; fill(); }, 24);
  }
  return { warm, cancel };
}

export function Thumbnail(props: { src: string; spotlightId?: string; fade?: boolean; failed?: () => void }) {
  // Keeping just the tile geometry avoids collapsing a row when its pixels
  // are released. A tray transition must not change the measured scroll anchor.
  return <If when={!imagesSuspended()} else={<View style={{ width: "100%", aspectRatio: 16 / 9 }} />}>
    <DecodedThumbnail {...props} />
  </If>;
}

function DecodedThumbnail(props: { src: string; spotlightId?: string; fade?: boolean; failed?: () => void }) {
  const stale = linkedSignal(() => { void props.spotlightId; return false; });
  const warm = computed(() => {
    const id = props.spotlightId;
    const file = id && !stale() ? tiles.get(id) : undefined;
    return file && recent.has(file) ? file : "";
  });
  const poster = computed(() => props.spotlightId && !warm() ? Library.spotlightPoster(props.spotlightId) : "");
  const src = linkedSignal(() => props.spotlightId ? warm() || poster() : props.src);
  effect(() => {
    const id = props.spotlightId;
    if (!id || warm()) return;
    // All shipped Spotlight cards already contain a complete 384px JPEG.
    // Only photos published after this build need an asynchronous lookup.
    if (poster() || motionHidden()) return;
    let mounted = true;
    const load = async () => {
      try {
        const value = await requestTile(id);
        if (mounted && value) src.set(value);
      } catch {
        if (mounted) props.failed?.();
      }
    };
    let cancel: (() => void) | undefined;
    const timer = setTimeout(() => { cancel = enqueueTile(load); }, 32);
    return () => {
      mounted = false;
      clearTimeout(timer);
      cancel?.();
    };
  });
  effect(() => {
    const url = src();
    // Inline Linux posters have no per-URL cache handle. Do not retain 120
    // base64 strings in addition to the native byte-limited pixel cache.
    if (!url || url.startsWith("data:")) return;
    const unpin = pin(url);
    recent.delete(url);
    recent.add(url);
    trimThumbnails();
    return unpin;
  });
  function decoded() {
    const id = props.spotlightId, file = src();
    if (!id || !file.startsWith("file:")) return;
    tiles.delete(id);
    tiles.set(id, file);
    if (tiles.size > CARD_LIMIT) tiles.delete(tiles.keys().next().value!);
  }
  function failed() {
    const id = props.spotlightId;
    if (id) tiles.delete(id);
    if (warm()) {
      // The disk cache can be evicted between visits. Re-enter the normal
      // poster -> verified tile path once, even if the user never scrolls.
      stale.set(true);
    } else if (poster() && src() !== poster()) src.set(poster());
    else props.failed?.();
  }
  return <Image src={src() || undefined} placeholder={src() !== poster() ? poster() || undefined : undefined}
    fadeDuration={props.fade && !reduceMotion() ? 115 : 0} onLoad={decoded} onError={failed} style={{ width: "100%", aspectRatio: 16 / 9 }} />;
}
