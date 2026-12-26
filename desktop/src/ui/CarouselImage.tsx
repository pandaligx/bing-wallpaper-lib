import { createMotion, effect, Image, signal, View } from "nsh";
import { Library } from "wallpaper-native";
import { releasePreview } from "./Thumbnail";
import { photoMotion } from "../preferences";
import { photoKey, type Photo } from "../library";
import { Text } from "./Text";
import { captionShade } from "./Glass";

export function CarouselImage(props: { photo: Photo; side?: boolean; shown?: (photo: Photo) => void }) {
  const layers = [signal<Photo | null>(null), signal<Photo | null>(null)];
  const sources = [signal(""), signal("")];
  const details = [signal(""), signal("")];
  const active = signal(-1);
  const blend = createMotion({ initial: { opacity: 0 } });
  const reveal = createMotion({ initial: { opacity: 0 } });
  let wanted: Photo;
  let front = -1, loading = -1;
  let busy = false, mounted = true;
  const decoded = ["", ""];
  const uri = (photo: Photo) => photo.id || (props.side ? photo.thumbnail : photo.preview || photo.thumbnail);
  function show(slot: number, url: string) {
    if (!mounted || loading !== slot) return;
    if (!url) { sources[slot].set(""); decoded[slot] = ""; ready(slot); }
    else if (decoded[slot] === url) ready(slot);
    else sources[slot].set(url);
  }

  function advance() {
    if (!mounted || busy || loading >= 0 || !wanted) return;
    if (front >= 0 && layers[front]() && photoKey(layers[front]()!) === photoKey(wanted) && uri(layers[front]()!) === uri(wanted)) return;
    const next = front === 0 ? 1 : 0;
    loading = next;
    const old = details[next]();
    details[next].set("");
    if (old) setTimeout(() => releasePreview(old), 0);
    layers[next].set(wanted);
    const id = wanted.id;
    if (!id) { show(next, uri(wanted)); return; }
    // Show the small card immediately. Keep it under the full-size image on a slow
    // connection and never ask for an original just to blur a side panel.
    const poster = Library.spotlightPoster(id);
    if (poster) show(next, poster);
    void Library.spotlightThumbnail(id).then((url) => {
      if (!mounted || layers[next]()?.id !== id) return;
      if (poster) {
        if (url && url !== poster) sources[next].set(url);
        return;
      }
      if (wanted.id !== id) { loading = -1; advance(); return; }
      show(next, url);
    }).catch(() => { if (!poster && mounted && layers[next]()?.id === id) failed(next); });
  }

  function ready(slot: number) {
    if (!mounted || loading !== slot) return;
    loading = -1;
    const photo = layers[slot]()!;
    if (photoKey(photo) !== photoKey(wanted) || uri(photo) !== uri(wanted)) {
      advance();
      return;
    }
    const previous = front;
    front = slot;
    active.set(slot);
    props.shown?.(photo);
    if (!props.side && photo.id && sources[slot]()) {
      const id = photo.id;
      void Library.spotlightPreview(id).then((url) => {
        if (mounted && layers[slot]()?.id === id) details[slot].set(url);
      }).catch(() => { /* The verified card stays visible while offline. */ });
    }
    const mode = photoMotion();
    if (previous < 0 || !uri(photo) || mode === "off") {
      blend.opacity.set(slot);
      if (!uri(photo) || mode === "off") reveal.opacity.set(1);
      else if (previous < 0) void reveal.play({ keyframes: { opacity: [0, 1] }, duration: mode === "reduced" ? 100 : 320, easing: "easeOut", ignoreReduceMotion: true });
      return;
    }
    busy = true;
    void blend.play({
      keyframes: { opacity: [previous, slot] },
      duration: mode === "reduced" ? 120 : 520, easing: "easeInOut", ignoreReduceMotion: true,
    }).then(({ finished }) => {
      if (!mounted || !finished) return;
      blend.opacity.set(slot);
      busy = false;
      advance();
    });
  }

  function failed(slot: number) {
    if (slot !== loading) return;
    const photo = layers[slot]()!;
    decoded[slot] = "";
    if (photoKey(photo) === photoKey(wanted) && !props.side && photo.thumbnail && sources[slot]() !== photo.thumbnail) {
      sources[slot].set(photo.thumbnail);
      return;
    }
    sources[slot].set("");
    // A failed replacement must leave the previous picture visible.
    if (front < 0 || photoKey(photo) !== photoKey(wanted)) ready(slot);
    else loading = -1;
  }

  effect(() => {
    const next = props.photo;
    wanted = next;
    // Start a single transition for the latest request after the row settles.
    // The slot reads in advance() must not subscribe this effect to its own writes.
    void Promise.resolve().then(() => { if (mounted && next === wanted) advance(); });
  });
  effect(() => () => {
    mounted = false;
    if (!props.side) for (const source of details) {
      const url = source();
      if (url.startsWith("file:")) releasePreview(url);
    }
    blend.stop();
    reveal.stop();
  });

  function layer(slot: number) {
    return (
      <View class="absolute inset-0" style={{ opacity: slot === 0 ? 1 : blend.opacity }}>
        <Image src={sources[slot]() || undefined} blurRadius={props.side ? 5 : 0}
          onLoad={() => { decoded[slot] = sources[slot](); ready(slot); }}
          onError={() => failed(slot)} class="absolute inset-0"
          style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        <If when={!!details[slot]()}>
          <Image src={details[slot]()} fadeDuration={photoMotion() === "off" ? 0 : 120}
            class="absolute inset-0" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </If>
        <If when={props.side ? null : layers[slot]()}>
          {(photo) => <View class="absolute bottom-0 inset-x-0 items-center px-3 pt-4 pb-2" style={captionShade}>
            <If when={!!photo().headline && photo().headline !== photo().date}>
              <Text class="text-sm text-white text-center line-clamp-1">{photo().headline}</Text>
            </If>
            <Text testID={active() === slot ? "hero-date" : undefined} class="text-xs text-white text-center">{photo().date}</Text>
          </View>}
        </If>
      </View>
    );
  }
  return <View style={{ width: "100%", height: "100%", opacity: reveal.opacity, pointerEvents: "none" }}>
    <View class="absolute inset-0" style={{ opacity: props.side ? 0.75 : 1 }}>{layer(0)}{layer(1)}</View>
  </View>;
}
