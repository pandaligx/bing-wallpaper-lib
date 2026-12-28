import { createMotion, effect, linkedSignal, reduceMotion, View } from "nsh";
import type { Bounds, ViewRef } from "nsh";
import { Radio, RadioGroup } from "nsh/base";
import { glass, glassMotion } from "./Glass";
import { Text } from "./Text";

export function GlassSegments<T extends string>(props: {
  label: string; options: readonly T[]; value: T; title: (option: T) => string; select: (option: T) => void;
  itemId: (option: T) => string; floating?: boolean;
}) {
  const layout = new Map<T, Bounds>();
  const selection = linkedSignal(() => layout.get(props.value) ?? null);
  const motion = createMotion({ initial: { translateX: 0, translateY: 0 } });
  let current: T | undefined;

  function place(value: T) {
    const next = selection();
    if (!next) return;
    const { x, y } = next.origin;
    const animate = current !== undefined && current !== value && !reduceMotion();
    current = value;
    if (animate) {
      void motion.translateX.spring(x, glassMotion.lens);
      void motion.translateY.spring(y, glassMotion.lens);
    } else {
      motion.translateX.set(x);
      motion.translateY.set(y);
    }
  }
  effect(() => place(props.value));

  return <RadioGroup accessibilityLabel={props.label}
    class={"self-start min-w-0 max-w-full flex-row flex-wrap items-center p-1 " + (props.floating ? "rounded-full" : "rounded-2xl")}
    style={glass(props.floating ? "floating" : "well")}>
    <If when={selection()}>
      {(box) => <View importantForAccessibility="no-hide-descendants" class="absolute left-0 top-0" style={{
        pointerEvents: "none", width: box().size.width, height: box().size.height,
        transform: [{ translateX: motion.translateX }, { translateY: motion.translateY }],
      }}>
        <View class="absolute inset-0 rounded-full" style={glass("selection")} />
      </View>}
    </If>
    <Each of={props.options}>
      {(option) => {
        let radio: ViewRef | undefined;
        return <Radio ref={(view) => { radio = view; }}
          testID={props.itemId(option())} accessibilityLabel={props.title(option())}
          checked={props.value === option()} onChange={() => {
            props.select(option());
            // An unchecked radio becomes the group's tab stop after selection.
            radio?.focus();
          }}
          onLayout={({ bounds }) => {
            layout.set(option(), bounds);
            if (props.value === option()) selection.set(bounds);
          }}
          class="min-h-7 min-w-0 items-center justify-center rounded-full px-2 focus-visible:ring-1 focus-visible:ring-muted-foreground/60"
          hoverStyle={glass("hover")} activeStyle={glass("pressed")}>
          <Text class="text-xs text-foreground">{props.title(option())}</Text>
        </Radio>;
      }}
    </Each>
  </RadioGroup>;
}
