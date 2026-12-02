import { effect, Image } from "nsh";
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
export function Thumbnail(props: { src: string; failed?: () => void }) {
  effect(() => {
    const url = props.src;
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
  return <Image src={props.src} onError={props.failed} style={{ width: "100%", aspectRatio: 16 / 9 }} />;
}
