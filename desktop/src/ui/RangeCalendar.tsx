import { Scroll, View, windowSize } from "nsh";
import { Calendar } from "nsh/base";
import type { CalendarEntry } from "nsh/base";
import { monthNames, smoothWheel, t, uiFontSize } from "../preferences";
import { Action } from "./Action";
import { Icon } from "./Icon";
import { Text } from "./Text";
import { GlassDialog, dialogClass, glass } from "./Glass";

export type DateRange = [string | null, string | null];
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function RangeCalendar(props: {
  min: string;
  max: string;
  value: DateRange;
  choose: (value: DateRange) => void;
  close: () => void;
}) {
  function item(entry: CalendarEntry) {
    if (entry.kind === "previous" || entry.kind === "next")
      return <Icon name={entry.kind === "previous" ? "chevron-left" : "chevron-right"} size={14} />;
    if (entry.kind === "weekday")
      return <Text class="text-xs text-muted-foreground">{t(weekdays[entry.value])}</Text>;
    return (
      <Text class="text-xs text-foreground group-selected:text-primary-foreground">
        {entry.kind === "month" || entry.kind === "monthToggle"
          ? t(monthNames[entry.month - 1])
          : entry.value}
      </Text>
    );
  }
  return (
    <GlassDialog
      open
      accessibilityLabel={t("Select a date range")}
      class={dialogClass + " p-2"}
      style={{ ...glass("calendarBase"), width: Math.min(Math.max(318, uiFontSize() * 19), windowSize().width - 16) }}
      backdropStyle={glass("scrim")}
      onOpenChange={({ open }) => {
        if (!open) props.close();
      }}
    >
      <View class="flex-row items-center px-1">
        <Text class="flex-1 text-xs font-semibold text-popover-foreground">{t("Select a date range")}</Text>
        <Action id="close-range" icon="x" label={t("Close")} press={props.close} />
      </View>
      <Scroll
        testID="range-scroll"
        smoothWheel={smoothWheel()}
        style={{ maxHeight: Math.max(60, windowSize().height - 66) }}
      >
        <Calendar
          range
          previousAccessibilityLabel={t("Previous page")}
          nextAccessibilityLabel={t("Next page")}
          value={props.value}
          disabledMatcher={{ before: props.min, after: props.max }}
          yearRange={[Number(props.min.slice(0, 4)), Number(props.max.slice(0, 4)) + 1]}
          headerClass="flex-row items-center justify-between"
          itemClass="group min-h-7 min-w-7 items-center justify-center rounded-full hover:bg-accent selected:bg-primary data-range-preview-middle:bg-accent data-range-preview-end:bg-accent disabled:opacity-35 focus-visible:ring-2 focus-visible:ring-ring"
          itemStyle={{ fontSize: uiFontSize() }}
          renderItem={item}
          onChange={({ value }) => {
            if (
              Array.isArray(value) &&
              value[0] &&
              value[1] &&
              value[0] >= props.min &&
              value[1] <= props.max
            )
              props.choose(value);
          }}
        />
      </Scroll>
    </GlassDialog>
  );
}
