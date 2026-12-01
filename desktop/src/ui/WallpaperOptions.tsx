import { colorScheme, createAnimatedValue, effect, reduceMotion, signal, View } from "nsh";
import { Text } from "./Text";
import { Icon } from "./Icon";
import { Input, Select, Switch, type InputProps } from "nsh/base";
import { uiFontSize } from "../preferences";
import { GlassFace, glass, menuItemClass, opaqueMaterials, popupClass } from "./Glass";
import { ActionHint } from "./Action";
import type { IconName } from "./Icon";

export function FieldLabel(props: { label: string }) {
  return <Text class="min-w-0 flex-1 text-xs text-foreground">{props.label}</Text>;
}

export function GlassInput(props: Pick<InputProps, "value" | "onChange" | "accessibilityLabel" | "testID"> & { grow?: boolean }) {
  return (
    <View class={props.grow ? "h-7 min-w-20 flex-1" : "h-7"} style={props.grow ? undefined : { width: 84 }}>
      <GlassFace finish="field" radius={14} />
      <Input testID={props.testID} accessibilityLabel={props.accessibilityLabel} value={props.value} onChange={props.onChange}
        class="h-full w-full rounded-full bg-transparent px-2 text-xs text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        style={{ fontSize: uiFontSize() }} />
    </View>
  );
}

export type Choice = { title: string; value: string; disabled?: boolean };
export function ToolbarChoice(props: {
  id: string; label: string; icon: IconName; items: Choice[]; value: string; choose: (v: string) => void;
}) {
  return (
    <Select testID={"toolbar-" + props.id} accessibilityLabel={props.label}
      class="rounded-full focus-visible:ring-2 focus-visible:ring-ring"
      tooltip={<ActionHint id={"hint-" + props.id} label={props.label} />}
      items={props.items} value={props.value} onChange={({ value }) => { if (value) props.choose(value); }}
      popupClass={popupClass + " p-1"} popupStyle={{ ...glass("popup"), minWidth: 152 }}
      itemClass={menuItemClass} trigger={
        <View class="h-7 w-7 items-center justify-center rounded-full hover:bg-accent">
          <Icon name={props.icon} size={14} />
        </View>
      } renderItem={(item) => <Text class="text-xs text-foreground">{item.title}</Text>} />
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
  return (
    <View class="min-h-8 flex-row items-center gap-2">
      <If when={!props.hideLabel}>
        <FieldLabel label={props.label} />
      </If>
      <Select
        testID={props.id}
        items={props.items}
        value={props.value}
        accessibilityLabel={props.label}
        onChange={({ value }) => {
          if (value !== null) props.choose(value);
        }}
        popupClass={popupClass + " p-1"}
        popupStyle={glass("popup")}
        itemClass={menuItemClass}
        trigger={
          <View class="min-h-7 min-w-0 flex-row items-center gap-2 rounded-full px-2 hover:bg-accent">
            <GlassFace finish="field" radius={14} />
            <Text class="min-w-0 shrink text-xs text-foreground line-clamp-1">
              {props.items.find((i) => i.value === props.value)?.title ?? props.value}
            </Text>
            <Icon name="chevron-down" ink="muted-foreground" />
          </View>
        }
        renderItem={(item) => <Text class="text-xs text-foreground">{item.title}</Text>}
      />
    </View>
  );
}
interface ToggleProps {
  id?: string;
  label: string;
  value: boolean;
  disabled?: boolean;
  change: (v: boolean) => void;
}

function SwitchTrack(props: ToggleProps) {
  const travel = 15;
  const position = createAnimatedValue(props.value ? travel : 0);
  const lift = createAnimatedValue(0);
  const lens = signal(false);
  const scale = lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0.9 / 0.65] });
  const face = lift.interpolate({ inputRange: [0, 1], outputRange: [1, 0.15] });
  const fill = position.interpolate({ inputRange: [0, travel], outputRange: [0, 1] });
  const x = position.interpolate({
    inputRange: [-travel, 0, travel, travel * 2], outputRange: [-travel / 22, 0, travel, travel + travel / 22],
  });
  let disposed = false;
  let dragging = false;
  function settle(checked: boolean) {
    const end = checked ? travel : 0;
    if (reduceMotion()) position.set(end);
    else void position.spring(end, { stiffness: 1000, damping: 80 });
  }
  function press(down: boolean) {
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
  effect(() => settle(props.value));
  effect(() => () => { disposed = true; void position.stop(); void lift.stop(); });
  return <View testID={props.id && props.id + "-track"} importantForAccessibility="no-hide-descendants"
    class="shrink-0 justify-center rounded-full" disabled={props.disabled}
    style={{ width: 40, height: 19, backgroundColor: colorScheme() === "dark" ? "rgba(235,235,245,.3)" : "rgba(59,59,66,.3)" }}
    pan={props.disabled ? undefined : { x: position }} panActivation={{ activeOffsetX: 4, failOffsetY: 10 }}
    onPressDown={() => press(true)} onPressUp={() => { if (!dragging) press(false); }}
    onPress={() => props.change(!props.value)}
    onPanStart={() => { dragging = true; press(true); }}
    onPanEnd={(e) => {
      dragging = false;
      press(false);
      const next = !e.cancelled && Math.abs(e.translation.y) <= 24 && !props.disabled
        ? (e.value?.x ?? (props.value ? travel : 0) + e.translation.x) > travel / 2 : props.value;
      settle(props.value);
      if (next !== props.value) props.change(next);
    }}>
    <View class="absolute inset-0 rounded-full" style={{ pointerEvents: "none", opacity: fill,
      backgroundColor: colorScheme() === "dark" ? "#30d158" : "#34c759" }} />
    <View style={{ ...glass("thumb"), pointerEvents: "none", width: 22, height: 16, marginLeft: 1.5,
      borderRadius: 8, transform: [{ translateX: x }, { scale }] }}>
      <If when={lens() && !opaqueMaterials()}><GlassFace finish="thumb" radius={8} /></If>
      <View class="absolute inset-0 rounded-full bg-white" style={{ opacity: opaqueMaterials() ? 1 : face }} />
    </View>
  </View>;
}

export function Toggle(props: ToggleProps) {
  return (
    <Switch
        testID={props.id}
        checked={props.value}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        onChange={({ checked }) => props.change(checked)}
        trackClass="hidden"
        class="min-h-8 flex-row items-center gap-2 rounded-lg focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45"
    >
      <FieldLabel label={props.label} />
      <SwitchTrack {...props} />
    </Switch>
  );
}
