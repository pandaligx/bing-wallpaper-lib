import { effect, signal, View } from "nsh";
import { Library } from "wallpaper-native";
import type { Photo } from "../library";
import { preferences } from "../preferences";
import { GlassFace } from "./Glass";
import { Icon, type IconName } from "./Icon";
import { Text } from "./Text";

type Pixels = [number, number];
const cache = new Map<string, Pixels>();
const pending = new Map<string, Promise<Pixels | null>>();
const retryAt = new Map<string, number>();

function originalSize(photo: Photo): Promise<Pixels | null> {
  const key = photo.date + "|" + photo.preview;
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);
  if ((retryAt.get(key) ?? 0) > Date.now()) return Promise.resolve(null);
  const loading = pending.get(key);
  if (loading) return loading;
  const result = (async () => {
    const raw = await Library.bingOriginalSize(photo.date);
    const size: Pixels = JSON.parse(raw);
    if (!(size[0] > 0 && size[1] > 0)) throw Error("Invalid dimensions");
    cache.set(key, size);
    retryAt.delete(key);
    return size;
  })().catch(() => {
    retryAt.set(key, Date.now() + 60_000);
    return null;
  }).finally(() => pending.delete(key));
  pending.set(key, result);
  return result;
}

function quality(w: number, h: number, mode: string): {label: string; icon?: IconName} {
  const long = Math.max(w, h), short = Math.min(w, h);
  if (long >= 3840 && short >= 2160) {
    if (mode === "original") return {label:"UHD", icon:"quality-uhd"};
    if (mode === "four_k") return {label:"4K", icon:"quality-4k"};
  }
  if (long >= 2560 && short >= 1440 && mode !== "one_k") return {label:"2K", icon:"quality-2k"};
  if (long >= 1920 && short >= 1080) return {label:"1K", icon:"quality-1k"};
  return {label:w + "×" + h};
}

export function QualityBadge(props: {photo: Photo; id: string; besideClose?: boolean}) {
  const pixels = signal<Pixels | null>(null);
  effect(() => {
    const p = props.photo;
    pixels.set(p.width && p.height ? [p.width, p.height] : null);
    if (p.id || (p.width && p.height)) return;
    let mounted = true;
    const timer = setTimeout(() => {
      void originalSize(p).then(size => { if (mounted) pixels.set(size); });
    }, 140);
    return () => { mounted = false; clearTimeout(timer); };
  });
  return <If when={pixels()}>{(size) => {
    const badge = () => quality(size()[0], size()[1], preferences()?.download_resolution ?? "original");
    return <View testID={props.id} accessibilityLabel={badge().label + " · " + size().join(" × ")}
      class={"absolute top-2 h-6 px-1.5 flex-row gap-0.5 items-center justify-center rounded-full overflow-hidden " +
        (props.besideClose ? "right-12" : "right-2")}
      style={{pointerEvents:"none", backgroundColor:"#10141c91"}}>
      <GlassFace finish="clear" radius={12} />
      <If when={badge().icon}>{(icon) => <Icon name={icon()} size={22} ink="white" />}</If>
      <If when={!badge().icon}><Text class="text-xs text-white">{badge().label}</Text></If>
    </View>;
  }}</If>;
}
