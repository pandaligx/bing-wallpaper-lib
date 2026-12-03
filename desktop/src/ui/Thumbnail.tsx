import { effect, Image, signal } from "nsh";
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
const pending = new Set<() => Promise<void>>();
let loading = 0;
function pump() {
  for (const next of pending) {
    if (loading >= 2) break;
    pending.delete(next);
    loading++;
    void next().finally(() => { loading--; pump(); });
  }
}

export function Thumbnail(props: { src: string; spotlightId?: string; failed?: () => void }) {
  const src = signal("");
  effect(() => {
    const id = props.spotlightId;
    if (!id) { src.set(props.src); return; }
    src.set("");
    let mounted = true;
    const load = async () => {
      try {
        const value = await Library.spotlightThumbnail(id);
        if (mounted) src.set(value);
      } catch {
        if (mounted) props.failed?.();
      }
    };
    pending.add(load);
    pump();
    return () => { mounted = false; pending.delete(load); };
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
  return <Image src={src() || undefined} onError={props.failed} style={{ width: "100%", aspectRatio: 16 / 9 }} />;
}
