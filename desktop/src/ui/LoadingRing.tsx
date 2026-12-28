import { createMotion, effect, Text as NativeText, View } from "nsh";
import { glass } from "./Glass";
import { Icon } from "./Icon";

// One overlay for stills and videos. Its animation never drives reactive state.
// Only keep the native animation clock alive while the ring is visible.
export function LoadingRing(props: { id: string; description: string; label: string }) {
  const spin = createMotion();
  effect(() => {
    // The small activity indicator conveys progress even with Windows
    // client-area effects off. Leave photo and dialog motion preferences alone.
    void spin.play({
      keyframes: [{ rotate: 0 }, { rotate: 360 }],
      duration: 900, iterations: "infinite", easing: "linear", ignoreReduceMotion: true,
    });
    return () => spin.stop();
  });
  return (
    <View class="absolute inset-0 items-center justify-center" style={{ pointerEvents: "none" }}>
      <View testID={props.id} role="progressbar" accessibilityLabel={props.description}
        accessibilityValue={{ text: props.label }}
        class="items-center justify-center rounded-full" style={{ width: 54, height: 54, ...glass("photoBadge") }}>
        <View class="absolute inset-0 items-center justify-center" style={{ transform: [{ rotate: spin.rotate }] }}>
          <Icon name="loading-ring" ink="white" size={52} />
        </View>
        <NativeText testID={props.id + "-value"} class="text-white font-medium text-center"
          style={{ fontSize: 11 }}>{props.label}</NativeText>
      </View>
    </View>
  );
}

// Reserve completion for the media's onLoad. No clock-based percentages.
export function loadingLabel(received: number, total: number) {
  if (!(received > 0)) return "0%";
  if (total > 0) return Math.min(99, Math.floor(100 * received / total)) + "%";
  if (received < 1024) return received + "B";
  if (received < 1048576) return Math.floor(received / 1024) + "K";
  return (received / 1048576).toFixed(1) + "M";
}
