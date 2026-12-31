import { createAnimatedValue, effect, reduceMotion, signal, View } from "nsh";
import { Text } from "./Text";
import { Icon } from "./Icon";
import { Input, Select, Slider, Switch, type InputProps } from "nsh/base";
import { run, uiFontSize } from "../preferences";
import { GlassFace, GlassSelectTrigger, glass, menuItemClass, opaqueMaterials, popupClass } from "./Glass";
import { ActionHint } from "./Action";
import type { IconName } from "./Icon";

export function FieldLabel(props: { label: string }) {
  return <Text class="min-w-0 flex-1 text-xs text-foreground">{props.label}</Text>;
}

export function GlassInput(props: Pick<InputProps, "value" | "onChange" | "accessibilityLabel" | "testID" | "placeholder" | "maxLength" | "onSubmit"> & { grow?: boolean }) {
  return (
    <View class={"h-7 rounded-full " + (props.grow ? "min-w-20 flex-1" : "")}
      style={[glass("well"), props.grow ? undefined : { width: 84 }]}>
      <Input testID={props.testID} autoCorrect={false} autoCapitalize="none"
        placeholder={props.placeholder} maxLength={props.maxLength} onSubmit={props.onSubmit}
        accessibilityLabel={props.accessibilityLabel} value={props.value} onChange={props.onChange}
        class="h-full w-full rounded-full bg-transparent px-2 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-muted-foreground/60"
        style={{ fontSize: uiFontSize() }} />
    </View>
  );
}

export type Choice = { title: string; value: string; disabled?: boolean };
export function ToolbarChoice(props: {
  id: string; label: string; icon: IconName; items: Choice[]; value: string; choose: (v: string) => void;
}) {
  const expanded = signal(false);
  return (
    <Select onOpenChange={({open}) => expanded.set(open)} testID={"toolbar-" + props.id} accessibilityLabel={props.label}
      class="rounded-full focus-visible:ring-1 focus-visible:ring-muted-foreground/60"
      tooltip={<ActionHint id={"hint-" + props.id} label={props.label} />}
      items={props.items} value={props.value} onChange={({ value }) => { if (value) props.choose(value); }}
      popupClass={popupClass + " p-1"} popupStyle={{ ...glass("popup"), minWidth: 152 }}
      itemClass={menuItemClass} itemStyle={{ fontSize: uiFontSize() }} trigger={
        <GlassSelectTrigger iconOnly expanded={expanded()}>
          <Icon name={props.icon} size={14} />
        </GlassSelectTrigger>
      } />
  );
}
export function ChoiceField(props: {
  id?: string;
  label: string;
  hideLabel?: boolean;
  items: Choice[];
  value: string;
  choose: (v: string) => void;
}) {
  const expanded = signal(false);
  return (
    <View class="min-h-8 flex-row items-center gap-2">
      <If when={!props.hideLabel}>
        <FieldLabel label={props.label} />
      </If>
      <Select
        onOpenChange={({open}) => expanded.set(open)}
        class="rounded-full focus-visible:ring-1 focus-visible:ring-muted-foreground/60"
        testID={props.id}
        items={props.items}
        value={props.value}
        accessibilityLabel={props.label}
        onChange={({ value }) => {
          if (value !== null) props.choose(value);
        }}
        popupClass={popupClass + " p-1"}
        popupStyle={glass("popup")}
        itemClass={menuItemClass} itemStyle={{ fontSize: uiFontSize() }}
        trigger={
          <GlassSelectTrigger id={props.id && props.id+"-button"} expanded={expanded()}>
            <Text class="min-w-0 shrink text-xs text-foreground line-clamp-1">
              {props.items.find((i) => i.value === props.value)?.title ?? props.value}
            </Text>
            <Icon name="chevron-down" ink="muted-foreground" />
          </GlassSelectTrigger>
        }
      />
    </View>
  );
}
interface ToggleProps {
  id?: string;
  label: string;
  value: boolean;
  disabled?: boolean;
  change: (v: boolean) => unknown;
}

function thumbLift(kind: "slider" | "switch") {
  const lift = createAnimatedValue(0);
  const lens = signal(false);
  const scale = lift.interpolate({ inputRange: [0, 1], outputRange: [1, kind === "slider" ? 1 / 0.6 : 0.9 / 0.65] });
  const face = lift.interpolate({ inputRange: [0, 1], outputRange: [1, kind === "slider" ? 0.05 : 0.15] });
  let disposed = false;
  let held = false;
  function press(down: boolean) {
    if (down === held) return;
    held = down;
    if (down) lens.set(true);
    if (reduceMotion()) {
      lift.set(down ? 1 : 0);
      lens.set(down);
    } else {
      void lift.spring(down ? 1 : 0, { stiffness: 2000, damping: 80 }).then(({ finished }) => {
        if (finished && !down && !disposed) lens.set(false);
      });
    }
  }
  effect(() => () => { disposed = true; void lift.stop(); });
  return { lens, scale, face, press };
}

export function FontSizeSlider(props: { label: string; save: (size: number) => void }) {
  const { lens, scale, face, press } = thumbLift("slider");
  // The native thumb is centered on each endpoint. Its glass face
  // expands to 40 px under a finger, so reserve space outside the track.
  return <View class="mx-4 h-8 shrink justify-center" style={{ width: 120 }}
    onTouchStartCapture={() => press(true)} onTouchEndCapture={() => press(false)}
    onTouchCancelCapture={() => press(false)}>
    <Slider testID="font-size" min={10} max={20} step={1} value={uiFontSize()}
      accessibilityLabel={props.label} class="w-full"
      trackClass="h-8 justify-center" indicatorClass="h-1.5 rounded-full" indicatorStyle={glass("progressRail")}
      rangeClass="rounded-full" rangeStyle={glass("progressInk")}
      thumbClass={"rounded-full focus-visible:ring-1 focus-visible:ring-muted-foreground/60 " + (lens() ? "bg-transparent" : "bg-white")}
      thumbStyle={{ width: 24, height: 16, ...(lens() ? {} : glass("thumb")) }}
      renderThumb={() => <If when={lens()}>
        <View testID="font-size-lens" class="absolute inset-0 rounded-full" importantForAccessibility="no-hide-descendants"
          style={{ ...glass("thumb"), pointerEvents: "none", transform: [{ scale }] }}>
          <If when={!opaqueMaterials()}><GlassFace finish="slider" radius={8} /></If>
          <View class="absolute inset-0 rounded-full bg-white" style={{ opacity: opaqueMaterials() ? 1 : face }} />
        </View>
      </If>}
      onChange={({ value }) => { if (typeof value === "number") uiFontSize.set(value); }}
      onChangeEnd={({ value }) => { press(false); if (typeof value === "number") props.save(value); }} />
  </View>;
}

function SwitchTrack(props: ToggleProps) {
  // Glisse draws its switch in a 160 × 67 space. Scale the whole control
  // together so the lift, travel and end insets keep the same proportions.
  const unit = 16 / 67;
  const travel = 57.9 * unit;
  const thumbWidth = 146 * 0.65 * unit, thumbHeight = 92 * 0.65 * unit;
  const position = createAnimatedValue(props.value ? travel : 0);
  const { lens, scale, face, press } = thumbLift("switch");
  const fill = position.interpolate({ inputRange: [0, travel], outputRange: [0, 1] });
  const x = position.interpolate({
    inputRange: [-travel, 0, travel, travel * 2], outputRange: [-travel / 22, 0, travel, travel + travel / 22],
  });
  let dragging = false;
  function settle(checked: boolean) {
    const end = checked ? travel : 0;
    if (reduceMotion()) position.set(end);
    else void position.spring(end, { stiffness: 1000, damping: 80 });
  }
  effect(() => settle(props.value));
  effect(() => () => { void position.stop(); });
  return <View testID={props.id && props.id + "-track"} importantForAccessibility="no-hide-descendants"
    class="justify-center rounded-full" disabled={props.disabled}
    style={{ width: 160 * unit, height: 16 }}
    pan={props.disabled ? undefined : { x: position }} panActivation={{ activeOffsetX: 4, failOffsetY: 10 }}
    onPressDown={() => press(true)} onPressUp={() => { if (!dragging) press(false); }}
    onPress={() => props.change(!props.value)}
    onPanStart={() => { dragging = true; press(true); }}
    onPanEnd={(e) => {
      dragging = false;
      press(false);
      const next = !e.cancelled && Math.abs(e.translation.y) <= 24 && !props.disabled
        ? (e.value?.x ?? (props.value ? travel : 0) + e.translation.x) > travel / 2 : props.value;
      settle(next);
      if (next !== props.value) props.change(next);
    }}>
    <View class="absolute inset-0 rounded-full" style={{ pointerEvents: "none", opacity: fill,
      ...glass("switchOn") }} />
    <View testID={props.id && props.id + "-thumb"} class="absolute" style={{ pointerEvents: "none",
      width: thumbWidth, height: thumbHeight, top: (16 - thumbHeight) / 2,
      left: (-21.95 + 146 * (1 - 0.65) / 2) * unit, borderRadius: thumbHeight / 2,
      ...glass("thumb"),
      transform: [{ translateX: x }, { scale }] }}>
      <If when={lens() && !opaqueMaterials()}><GlassFace finish="thumb" radius={thumbHeight / 2} /></If>
      <View class="absolute inset-0 rounded-full bg-white" style={{ opacity: opaqueMaterials() ? 1 : face }} />
    </View>
  </View>;
}

export function Toggle(props: ToggleProps) {
  const pending = signal<boolean | null>(null);
  const checked = () => pending() ?? props.value;
  function change(next: boolean) {
    if (props.disabled || pending() !== null || next === props.value) return;
    pending.set(next);
    run(async () => {
      try { await props.change(next); }
      finally { pending.set(null); }
    });
  }
  return (
    <Switch
        testID={props.id}
        checked={checked()}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        onChange={({ checked }) => change(checked)}
        trackClass="shrink-0 rounded-full justify-center"
        trackStyle={{ width: 160 * 16 / 67, height: 16, ...glass("switchOff") }}
        thumbClass="w-full h-full justify-center rounded-full"
        thumb={<SwitchTrack id={props.id} label={props.label} value={checked()}
          disabled={props.disabled || pending() !== null} change={change} />}
        class="min-h-8 flex-row-reverse items-center gap-2 rounded-lg focus-visible:ring-1 focus-visible:ring-muted-foreground/60 disabled:opacity-45"
    >
      <FieldLabel label={props.label} />
    </Switch>
  );
}
