import { computed, View, windowSize } from "nsh";
import { Select, type SelectItem } from "nsh/base";
import { t, uiFontSize } from "../preferences";
import { GlassFace, glass, popupClass, menuItemClass } from "./Glass";
import { Icon } from "./Icon";
import { Text } from "./Text";

export function MotionPicker(props: {
  id: string; value: string; items: SelectItem[]; label: string; width: number;
  searchable?: boolean; disabled?: boolean; prepare?: () => void;
  choose: (key: string) => void;
}) {
  const current = computed(() => props.items.find(i => i.value === props.value)?.title ?? props.label);
  return <Select testID={props.id} accessibilityLabel={props.label}
    items={props.items} value={props.value || null}
    searchable={props.searchable} disabled={props.disabled}
    searchPlaceholder={t("Browse tags")} searchAccessibilityLabel={t("Browse tags")}
    searchTestID={props.id + "-search"} placement="bottom" align="start" offset={4} margin={8}
    onOpen={() => props.prepare?.()}
    onChange={({value}) => { if (value && value !== props.value) props.choose(value); }}
    popupClass={popupClass + " p-1"} popupStyle={[glass("popup"), {
      minWidth: Math.min(props.searchable ? 218 : 136, windowSize().width - 22),
      maxWidth: Math.max(150, windowSize().width - 22),
    }]}
    listStyle={{ maxHeight: Math.max(78, Math.min(354, windowSize().height - 120)) }}
    searchClass="h-8 rounded-lg border border-border bg-card text-xs text-foreground px-2"
    searchStyle={{fontSize:uiFontSize()}}
    itemClass={menuItemClass + " text-xs text-foreground"}
    itemStyle={{ fontSize: uiFontSize() }}
    groupClass="px-2 py-1 text-xs text-muted-foreground"
    empty={<Text class="p-2 text-xs text-muted-foreground">{t("No videos found")}</Text>}
    trigger={<View testID={props.id + "-button"}
      class="h-7 min-w-0 flex-row items-center gap-1 rounded-full pl-3 pr-2 hover:bg-accent active:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      style={{ width: props.width }}>
      <GlassFace radius={14} finish="field" />
      <Text class="min-w-0 flex-1 text-xs text-foreground line-clamp-1">{current()}</Text>
      <Icon name="chevron-down" size={12} ink="muted-foreground" />
    </View>} />;
}
