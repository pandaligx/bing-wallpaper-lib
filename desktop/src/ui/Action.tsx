import { Text } from "./Text";
import { t } from "../preferences";
import { View, windowSize } from "nsh";
import type { ViewRef } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { Icon, type IconName } from "./Icon";
import { feedback, gleam, GlassGroup, glass, glassPress, Highlight, PhotoLens, popupClass } from "./Glass";

interface ActionProps {
  id?: string;
  count?: number;
  small?: boolean;
  onGlass?: boolean;
  floating?: boolean;
  withLabel?: boolean;
  label: string;
  shortLabel?: string;
  press: () => void;
  icon?: IconName;
  row?: boolean;
  navigation?: boolean;
  inline?: boolean;
  wrapLabel?: boolean;
  dialogLayout?: "row" | "column";
  primary?: boolean;
  destructive?: boolean;
  filled?: boolean;
  selected?: boolean;
  disclosure?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  buttonRef?: (button: ViewRef) => void;
}

export function ActionHint(props: { label: string; id?: string }) {
  return <Tooltip class={popupClass + " px-2 py-1"} style={glass("popup")}>
    <Text testID={props.id} class="text-xs text-popover-foreground">{props.label}</Text>
  </Tooltip>;
}

export function Action(props: ActionProps) {
  const hasText = () => !props.icon || !!props.row || !!props.withLabel;
  // A group owns one material. A recycled tool, menu item or navigation row
  // changes its wash in place, without creating an animator or moving a list.
  const member = GlassGroup() || props.inline;
  const individual = !member && !props.navigation;
  const lens = (individual && !props.row) || props.onGlass ? glassPress(!props.dialogLayout) : undefined;
  const light = individual ? gleam() : undefined;
  const base = () => {
    if (props.navigation) return;
    if (props.onGlass) return glass("photoButton");
    if (props.primary) return glass(props.destructive ? "danger" : "primary");
    if (props.selected) return glass("selection");
    if (props.dialogLayout) return glass("dialogAction");
    return individual ? glass("button") : undefined;
  };
  function response(pressed: boolean) {
    if (props.disabled) return;
    if (props.navigation) return { opacity: pressed ? 0.56 : 0.78 };
    if (props.onGlass) return glass(pressed ? "photoDown" : "photoHover");
    if (props.primary) return props.destructive
      ? glass(pressed ? "dangerDown" : "dangerHover")
      : glass(pressed ? "actionDown" : "actionHover");
    if (props.selected) return glass(pressed ? "selectedDown" : "selectedHover");
    return individual ? glass(pressed ? "buttonDown" : "buttonHover") : glass(pressed ? "pressed" : "hover");
  }
  return (
    <Button
      ref={props.buttonRef}
      testID={props.id}
      accessibilityLabel={props.label}
      expanded={props.expanded ?? props.disclosure}
      selected={props.selected ?? props.filled}
      disabled={props.disabled}
      onPress={props.press}
      onLayout={light || lens ? ({ bounds: {size} }) => {
        light?.size(size.width, size.height);
        lens?.size(size.width, size.height);
      } : undefined}
      onMouseMove={light || lens ? e => {
        if (!props.disabled) light?.move(e);
        lens?.move(e.pagePosition, e.position);
      } : undefined}
      onMouseLeave={light?.reset}
      onPressDown={lens?.down}
      onPressUp={lens?.up}
      tooltip={!hasText() ? <ActionHint label={props.label} /> : undefined}
      style={[base(), feedback(), lens?.style]}
      activeStyle={response(true)}
      hoverStyle={response(false)}
      class={
        "flex-row items-center rounded-full focus-visible:ring-1 focus-visible:ring-muted-foreground/60 disabled:opacity-40 " +
        (props.dialogLayout === "row" ? "flex-1 min-w-0 " : props.dialogLayout === "column" ? "self-stretch " : "") +
        (props.row
          ? (props.wrapLabel ? "min-h-7 " : "h-7 ") + "min-w-0 gap-2 px-2"
          : hasText()
            ? "min-h-7 justify-center gap-1 px-3"
            : props.floating ? "h-9 w-9 justify-center" : "h-7 w-7 justify-center")
      }
    >
      {lens && props.onGlass ? <PhotoLens large={props.floating} pressed={lens.held()}
        pointer={lens.held() ? lens.pointer() : light?.point() ?? undefined} /> : null}
      {light ? <Highlight point={props.disabled || props.primary || props.onGlass ? null : light.point()} /> : null}
      {props.icon ? (
        <Icon
          name={props.icon}
          size={props.small ? 14 : props.floating ? 19 : 16}
          filled={props.filled}
          ink={
            props.onGlass
              ? "white"
              : props.primary
                ? "primary-foreground"
                : props.filled || (props.navigation && props.selected)
                  ? "primary"
                  : "foreground"
          }
        />
      ) : null}
      {hasText() ? (
        <Text
          class={
            (props.onGlass ? "text-white" : props.primary ? "text-primary-foreground" : props.navigation && props.selected ? "text-primary" : "text-foreground") +
            " min-w-0 shrink text-xs " + (props.dialogLayout ? "text-center" : props.wrapLabel ? "" : "line-clamp-1")
          }
        >
          {props.shortLabel ?? props.label}
        </Text>
      ) : null}
      {props.count !== undefined ? (
        <View class="ml-auto min-w-5 items-center rounded-full px-1.5" style={props.navigation ? undefined : glass(props.selected ? "selectedCount" : "counter")}>
          <Text testID={props.id ? props.id + "-count" : undefined} class={props.selected ? "text-xs text-foreground" : "text-xs text-muted-foreground"}>{props.count}</Text>
        </View>
      ) : null}
      <If when={props.disclosure !== undefined}>
        <Icon name={props.disclosure ? "chevron-down" : "chevron-right"} size={12} ink="muted-foreground" />
      </If>
    </Button>
  );
}

export function GlassAction(props: ActionProps) {
  return <Action {...props} onGlass />;
}

/** A named floating layer above all virtualized rows, including sticky headers. */
export function BackToTop(props:{ id:string; press:()=>void }) {
  return <View class="absolute bottom-3 right-4 rounded-full" style={{...glass("topButton"), zIndex:20}}>
    <GlassAction floating id={props.id} icon="arrow-up" label={t("Back to top")} press={props.press}/>
  </View>;
}

// Two equal actions share a row. A third takes its own row, as in a Glisse alert.
export function AlertActions(props: { actions: readonly ActionProps[] }) {
  const stacked = () => props.actions.length > 2 || windowSize().width < 300;
  return <View class={stacked() ? "gap-2" : "flex-row gap-2"}>
    <Each of={props.actions}>{(action) =>
      <Action {...action()} dialogLayout={stacked() ? "column" : "row"} />
    }</Each>
  </View>;
}
