import { computed, effect, Image, linkedSignal } from "nsh";
import { Library } from "wallpaper-native";

// Preserve hot cards when scrolling back across the 120-image boundary.
const visible = new Map<string, number>();
const recent = new Set<string>();
function trimThumbnails() {
  if (recent.size <= 120) return;
  for (const url of recent) {
    if (visible.has(url)) continue;
    recent.delete(url);
    if (!Library.releaseImage(url)) {
      Library.trimImages();
      recent.clear();
      for (const mounted of visible.keys()) recent.add(mounted);
      return;
    }
    if (recent.size <= 120) return;
  }
}
export function releasePreview(url: string) {
  if (url && !recent.has(url) && !Library.releaseImage(url)) Library.trimImages();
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

export function Thumbnail(props: { src: string; spotlightId?: string; failed?: () => void }) {
  const poster = computed(() => props.spotlightId ? Library.spotlightPoster(props.spotlightId) : "");
  const src = linkedSignal(() => props.spotlightId ? poster() : props.src);
  effect(() => {
    const id = props.spotlightId;
    if (!id) return;
    const immediate = poster();
    let mounted = true;
    const load = async () => {
      try {
        const value = await Library.spotlightThumbnail(id);
        if (mounted && value) src.set(value);
      } catch {
        if (mounted && !immediate) props.failed?.();
      }
    };
    const enqueue = () => { pending.push(load); pump(); };
    const timer = immediate ? setTimeout(enqueue, 85) : undefined;
    if (!immediate) enqueue();
    return () => {
      mounted = false;
      if (timer !== undefined) clearTimeout(timer);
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
  function failed() {
    if (poster() && src() !== poster()) src.set(poster());
    else props.failed?.();
  }
  return <Image src={src() || undefined} placeholder={src() !== poster() ? poster() || undefined : undefined}
    fadeDuration={0} onError={failed} style={{ width: "100%", aspectRatio: 16 / 9 }} />;
}
