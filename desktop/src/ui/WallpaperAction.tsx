import { computed, signal, View } from "nsh";
import { displays } from "nsh/desktop";
import { HoverCard } from "nsh/base";
import { Library } from "wallpaper-native";
import { Action } from "./Action";
import { glass, popupClass } from "./Glass";
import { canSetLockScreen, t } from "../preferences";

interface Display {
  id: string;
  label: string;
  width?: number;
  height?: number;
}
// Both the menu and Settings use the same enumeration. NSH cancels stale
// results when the desktop display list changes during a slow native call.
export const screens = computed(async (): Promise<Display[]> => {
  void displays();
  return JSON.parse(await Library.monitors());
}, { initialValue: [] as Display[] });
export function LockScreenAction(props: { id: string; disabled?: boolean; press: () => void }) {
  return <If when={canSetLockScreen()}>
    <Action id={props.id} icon="lock" label={t("Set as lock screen")} disabled={props.disabled} press={props.press} />
  </If>;
}
export function WallpaperAction(props: {
  id?: string;
  disabled?: boolean;
  apply: (monitor?: string) => void;
}) {
  const open = signal(false);
  const choose = (id: string) => {
    open.set(false);
    props.apply(id);
  };
  const trigger = () => (
    <Action
      id={props.id}
      icon="monitor"
      label={t("Set as wallpaper")}
      disabled={props.disabled}
      press={() => (screens().length > 1 ? open.set(!open()) : props.apply())}
    />
  );
  return (
    <If when={screens().length > 1} else={trigger()}>
      <HoverCard
        open={open() && !props.disabled}
        openDelay={200}
        closeDelay={240}
        onOpenChange={(e) => open.set(!props.disabled && e.open)}
        trigger={trigger()}
        popupClass={popupClass + " p-1"}
        popupStyle={glass("popup")}
      >
        <View role="group" accessibilityLabel={t("Multi-monitor wallpaper")}>
          <Action
            row
            id={props.id + "-all"}
            icon="monitor"
            label={t("Sync all displays")}
            press={() => choose("")}
          />
          <Each of={screens()}>
            {(screen) => (
              <Action
                row
                id={props.id + "-" + screen().id}
                icon="monitor"
                label={
                  screen().label + (screen().width ? " · " + screen().width + "×" + screen().height : "")
                }
                press={() => choose(screen().id)}
              />
            )}
          </Each>
        </View>
      </HoverCard>
    </If>
  );
}
