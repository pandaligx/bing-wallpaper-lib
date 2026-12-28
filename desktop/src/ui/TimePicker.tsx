import { List, Scroll, signal, View, windowSize } from "nsh";
import type { ListRef } from "nsh";
import { run, smoothWheel, t, uiFontSize } from "../preferences";
import { Action, AlertActions } from "./Action";
import { GlassDialog, dialogClass, glass } from "./Glass";
import { Text } from "./Text";

const digits = (n: number) => String(n).padStart(2, "0");

function Dial(props: { id: string; label: string; count: number; initial: number; choose: (n: number) => void }) {
  const count = props.count;
  const initial = count + props.initial;
  const selected = signal(props.initial);
  const row = Math.max(28, uiFontSize() + 12);
  const items = Array.from({ length: 3 * count + 4 }, (_, i) => (i - 2 + count) % count);
  let list: ListRef | undefined;
  let index = initial;
  function select(i: number) {
    index = Math.max(0, Math.min(count * 3 - 1, i));
    const value = index % count;
    selected.set(value);
    props.choose(value);
  }
  function move(i: number) {
    select(count + ((i % count + count) % count));
    list?.scrollToOffset({ offset: index * row, animated: false });
  }
  return <View class="min-w-0 flex-1 items-center gap-1">
    <Text class="text-xs text-muted-foreground">{props.label}</Text>
    <View testID={props.id} role="spinbutton" accessibilityLabel={props.label}
      accessibilityValue={{ min: 0, max: count - 1, now: selected(), text: digits(selected()) }}
      focusable captureKeys={["ArrowUp", "ArrowDown", "Home", "End"]}
      onKeyDown={({ key }) => {
        if (key === "ArrowDown") move(index + 1);
        if (key === "ArrowUp") move(index - 1);
        if (key === "Home") move(0);
        if (key === "End") move(count - 1);
      }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={({ actionName }) => {
        if (actionName === "increment" || actionName === "decrement") move(index + (actionName === "increment" ? 1 : -1));
      }}
      class="w-full overflow-hidden rounded-lg focus-visible:ring-2 focus-visible:ring-ring" style={{ height: row * 5 }}>
      <View class="absolute left-0 right-0 rounded-full" style={{ ...glass("selection"), top: row * 2, height: row, pointerEvents: "none" }} />
      <List testID={props.id + "-wheel"} ref={(node) => { list = node; }} class="flex-1"
        each={items} keyExtractor={(_, i) => String(i)} estimatedItemSize={row} initialScrollIndex={initial}
        scrollbar={false} smoothWheel={smoothWheel()} wheelLineHeight={row / 3} bounces={false}
        snapToInterval={row} decelerationRate="fast"
        onScroll={({ offset }) => select(Math.round(offset.y / row))}
        onScrollEnd={({ offset }) => {
          select(Math.round(offset.y / row));
          if (index < count || index >= 2 * count || Math.abs(offset.y - index * row) > 0.5) move(index);
        }}>
        {(value, i) => <View class="items-center justify-center" style={{ height: row }}
          onPress={() => move(i() - 2)}>
          <Text class={selected() === value() ? "text-base font-semibold text-foreground" : "text-sm text-muted-foreground"}>{digits(value())}</Text>
        </View>}
      </List>
    </View>
  </View>;
}

function PickerDialog(props: { hour: number; minute: number; close: () => void; save: (h: number, m: number) => Promise<void> }) {
  const hour = signal(props.hour), minute = signal(props.minute), saving = signal(false);
  return <GlassDialog open accessibilityLabel={t("Execution time")} class={dialogClass}
    style={{ width: Math.min(260, windowSize().width - 20) }} backdropStyle={glass("scrim")}
    onOpenChange={({ open }) => { if (!open && !saving()) props.close(); }}>
    <Scroll style={{ maxHeight: Math.max(60, windowSize().height - 24) }}>
      <View class="gap-3 p-3">
        <Text class="text-sm font-semibold text-foreground">{t("Execution time")}</Text>
        <View class="flex-row gap-2">
          <Dial id="time-hour" label={t("Hour")} count={24} initial={props.hour} choose={(n) => hour.set(n)} />
          <Dial id="time-minute" label={t("Minute")} count={60} initial={props.minute} choose={(n) => minute.set(n)} />
        </View>
        <AlertActions actions={[
          { id: "cancel-time", label: t("Cancel"), disabled: saving(), press: props.close },
          { id: "save-time", label: t("Save"), primary: true, disabled: saving(), press: () => {
            if (saving()) return;
            saving.set(true);
            run(async () => {
              try { await props.save(hour(), minute()); props.close(); }
              finally { saving.set(false); }
            });
          } },
        ]} />
      </View>
    </Scroll>
  </GlassDialog>;
}

export function TimePicker(props: { hour: number; minute: number; save: (h: number, m: number) => Promise<void> }) {
  const open = signal(false);
  return <View>
    <Action id="execution-time" label={digits(props.hour) + ":" + digits(props.minute)} press={() => open.set(true)} />
    <If when={open()}><PickerDialog hour={props.hour} minute={props.minute} save={props.save} close={() => open.set(false)} /></If>
  </View>;
}
