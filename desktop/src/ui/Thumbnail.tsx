import { computed, effect, Image, linkedSignal, reduceMotion } from "nsh";
import { imagesSuspended } from "../motion";
import { Library } from "wallpaper-native";

// Preserve hot cards when scrolling back across the 120-image boundary.
const CARD_LIMIT = 120;
const visible = new Map<string, number>();
const recent = new Set<string>();
function trimThumbnails() {
  if (recent.size <= CARD_LIMIT) return;
  for (const url of recent) {
    if (visible.has(url)) continue;
    recent.delete(url);
    if (!Library.releaseImage(url)) {
      Library.trimImages();
      recent.clear();
      for (const mounted of visible.keys()) recent.add(mounted);
      return;
    }
    if (recent.size <= CARD_LIMIT) return;
  }
}
export function releasePreview(url: string) {
  if (url && !recent.has(url) && !Library.releaseImage(url)) Library.trimImages();
}
// A virtual row can return several times per second. A decoded disk tile
// already in the LRU needs neither another base64 poster nor a Rust round trip.
// Keep only short file URIs, never a second copy of the image or its bytes.
const tiles = new Map<string, string>();
const requests = new Map<string, Promise<string>>();
export function forgetTiles() {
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
const pending: Array<() => Promise<void>> = [];
let loading = 0;
function pump() {
  while (loading < 6 && pending.length) {
    const next = pending.pop()!;
    loading++;
    void next().finally(() => { loading--; pump(); });
  }
}

export function Thumbnail(props: { src: string; spotlightId?: string; fade?: boolean; failed?: () => void }) {
  return <If when={!imagesSuspended()}><DecodedThumbnail {...props} /></If>;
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
    if (poster()) return;
    let mounted = true;
    const load = async () => {
      try {
        const value = await requestTile(id);
        if (mounted && value) src.set(value);
      } catch {
        if (mounted) props.failed?.();
      }
    };
    const enqueue = () => { pending.push(load); pump(); };
    const timer = setTimeout(enqueue, 32);
    return () => {
      mounted = false;
      clearTimeout(timer);
      const i = pending.indexOf(load);
      if (i >= 0) pending.splice(i, 1);
    };
  });
  effect(() => {
    const url = src();
    if (!url) return;
    visible.set(url, (visible.get(url) ?? 0) + 1);
    recent.delete(url);
    recent.add(url);
    trimThumbnails();
    return () => {
      const count = visible.get(url) ?? 1;
      if (count === 1) visible.delete(url);
      else visible.set(url, count - 1);
      trimThumbnails();
    };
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
