import { colorScheme, View } from "nsh";
import { Text } from "./Text";
import { Icon } from "./Icon";
import { Input, Select, Switch, type InputProps } from "nsh/base";
import { uiFontSize } from "../preferences";
import { GlassFace, glass, glassThumbClass, menuItemClass, popupClass } from "./Glass";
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
export function Toggle(props: {
  id?: string;
  label: string;
  value: boolean;
  disabled?: boolean;
  change: (v: boolean) => void;
}) {
  return (
    <View class="min-h-8 flex-row items-center gap-2">
      <FieldLabel label={props.label} />
      <Switch
        testID={props.id}
        checked={props.value}
        disabled={props.disabled}
        accessibilityLabel={props.label}
        onChange={({ checked }) => props.change(checked)}
        trackClass="justify-center rounded-full"
        hitSlop={4}
        trackStyle={{ width: 40, height: 19, backgroundColor: props.value
          ? (colorScheme() === "dark" ? "#30d158" : "#34c759")
          : (colorScheme() === "dark" ? "rgba(235,235,245,.3)" : "rgba(59,59,66,.3)") }}
        class="rounded-full focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45"
        thumbStyle={{ ...glass("thumb"), width: 22, height: 16, marginLeft: 1.5 }}
        thumbClass={glassThumbClass() + " checked:translate-x-[15px]"}
      />
    </View>
  );
}
