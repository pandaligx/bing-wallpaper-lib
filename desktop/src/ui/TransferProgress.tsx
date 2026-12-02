import { createMotion, effect, reduceMotion, signal } from "nsh";
import { Progress } from "nsh/base";
import { glass } from "./Glass";

export function TransferProgress(props: { label: string; received: number; total?: number | null; class?: string }) {
  const width = signal(0);
  const motion = createMotion({ initial: { translateX: 0, opacity: 1 } });
  const fraction = () => props.total && props.total > 0 ? Math.min(1, Math.max(0, props.received / props.total)) : undefined;
  let previousWidth = 0;
  effect(() => {
    const rail = width();
    if (rail <= 0) return;
    const reduced = reduceMotion();
    const done = fraction();
    if (done !== undefined) {
      const x = (done - 1) * rail;
      if (reduced || rail !== previousWidth) motion.translateX.set(x);
      else void motion.translateX.timing(x, { duration: 200, easing: "ease" });
      previousWidth = rail;
      return;
    }
    previousWidth = 0;
    void motion.play(reduced ? {
      keyframes: [{ opacity: 0.35 }, { opacity: 1 }],
      duration: 2000, direction: "alternate", iterations: "infinite", easing: "easeInOut", ignoreReduceMotion: true,
    } : {
      keyframes: [{ translateX: -0.4 * rail }, { translateX: rail }],
      duration: 1400, iterations: "infinite", easing: "easeInOut",
    });
    return () => { motion.stop(); motion.translateX.set(0); motion.opacity.set(1); };
  });
  return <Progress class={props.class} accessibilityLabel={props.label}
    onLayout={({ bounds }) => width.set(bounds.size.width)}
    indeterminate={fraction() === undefined} value={100 * (fraction() ?? 0)}
    trackClass="h-1.5 overflow-hidden rounded-full" trackStyle={glass("progressRail")}
    indicatorClass="h-1.5 rounded-full"
    indicatorStyle={width() > 0
      ? { ...glass("progressInk"), width: fraction() === undefined && !reduceMotion() ? "40%" : "100%", opacity: motion.opacity, transform: [{ translateX: motion.translateX }] }
      : glass("progressInk")} />;
}
