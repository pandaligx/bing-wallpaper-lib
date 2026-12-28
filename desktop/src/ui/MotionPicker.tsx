import { computed, signal, windowSize } from "nsh";
import { Select, type SelectItem } from "nsh/base";
import { t, uiFontSize } from "../preferences";
import { GlassSelectTrigger, glass, popupClass, menuItemClass } from "./Glass";
import { Icon } from "./Icon";
import { Text } from "./Text";

export function MotionPicker(props: {
  id: string; value: string; items: SelectItem[]; label: string; width: number;
  searchable?: boolean; disabled?: boolean; prepare?: () => void;
  choose: (key: string) => void;
}) {
  const current = computed(() => props.items.find(i => i.value === props.value)?.title ?? props.label);
  const expanded = signal(false);
  return <Select onOpenChange={({open}) => expanded.set(open)}
    class="rounded-full focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
    testID={props.id} accessibilityLabel={props.label}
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
    listStyle={{ maxHeight: Math.max(78, Math.min(336, windowSize().height - 120)) }}
    searchClass="h-8 rounded-lg text-xs text-foreground px-2 focus-visible:ring-2 focus-visible:ring-ring"
    searchStyle={{...glass("well"), fontSize:uiFontSize()}}
    itemClass={menuItemClass + " text-xs text-foreground"}
    itemStyle={{ fontSize: uiFontSize() }}
    groupClass="px-2 py-1 text-xs text-muted-foreground"
    empty={<Text class="p-2 text-xs text-muted-foreground">{t("No videos found")}</Text>}
    trigger={<GlassSelectTrigger id={props.id + "-button"} disabled={props.disabled}
      expanded={expanded()} width={props.width}>
      <Text class="min-w-0 flex-1 text-xs text-foreground line-clamp-1">{current()}</Text>
      <Icon name="chevron-down" size={12} ink="muted-foreground" />
    </GlassSelectTrigger>} />;
}
