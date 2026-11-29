import { createMotion, effect, Image, reduceMotion, signal, View } from "nsh";

const dissolveMs = 240;

// Keep the outgoing image mounted until the replacement has decoded. Only the
// opacity of the upper image changes during a dissolve, including on cache hits.
export function CarouselImage(props: { src: string; side?: boolean }) {
  const sources = [signal(""), signal("")];
  const blend = createMotion({ initial: { opacity: 0 } });
  let front = -1;
  let loading = -1;
  let wanted = "";
  const urls = ["", ""];
  let blending = false;
  let mounted = true;

  function advance() {
    if (!mounted || blending || loading >= 0 || !wanted || urls[front] === wanted) return;
    const next = front === 0 ? 1 : 0;
    loading = next;
    if (urls[next] === wanted) {
      ready(next);
    } else {
      urls[next] = wanted;
      sources[next].set(wanted);
    }
  }

  function ready(slot: number) {
    if (slot !== loading) return;
    loading = -1;
    if (urls[slot] !== wanted) {
      advance();
      return;
    }
    const previous = front;
    front = slot;
    if (previous < 0) {
      blend.opacity.set(slot);
      return;
    }
    blending = true;
    // A short luminance dissolve also works with Windows' spatial animations
    // disabled. Scrolling, layout and the rest of the window never move with it.
    void blend
      .play({
        keyframes: { opacity: [previous, slot] },
        duration: reduceMotion() ? 120 : dissolveMs,
        easing: "easeInOut",
        ignoreReduceMotion: true,
      })
      .then(() => {
        blending = false;
        advance();
      });
  }

  effect(() => {
    wanted = props.src;
    advance();
  });
  effect(() => () => {
    mounted = false;
    blend.stop();
  });

  function layer(slot: number) {
    return (
      <Image
        src={sources[slot]() || undefined}
        blurRadius={props.side ? 5 : 0}
        onLoad={() => ready(slot)}
        onError={() => ready(slot)}
        class="absolute inset-0"
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          opacity: slot === 0 ? 1 : blend.opacity,
        }}
      />
    );
  }
  return (
    <View
      style={{
        width: "100%",
        height: props.side ? "88%" : "100%",
        opacity: props.side ? 0.75 : 1,
        pointerEvents: "none",
      }}
    >
      {layer(0)}
      {layer(1)}
    </View>
  );
}
