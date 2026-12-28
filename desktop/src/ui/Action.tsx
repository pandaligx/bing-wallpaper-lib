import { Text } from "./Text";
import { t } from "../preferences";
import { signal, View, windowSize } from "nsh";
import type { ViewRef } from "nsh";
import { Button, Tooltip } from "nsh/base";
import { Icon, type IconName } from "./Icon";
import { GlassFace, glass, glassPress, PhotoLens, popupClass } from "./Glass";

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
  wrapLabel?: boolean;
  dialogLayout?: "row" | "column";
  primary?: boolean;
  destructive?: boolean;
  filled?: boolean;
  selected?: boolean;
  disclosure?: boolean;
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
  const lens = props.onGlass || (!props.row && !props.icon) ? glassPress(!props.dialogLayout) : undefined;
  const hover = props.onGlass ? signal(false) : undefined;
  const base =
    "flex-row items-center rounded-full transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ";
  return (
    <Button
      ref={props.buttonRef}
      testID={props.id}
      accessibilityLabel={props.label}
      expanded={props.disclosure}
      selected={props.selected ?? props.filled}
      disabled={props.disabled}
      onPress={props.press}
      onLayout={lens ? ({bounds}) => lens.size(bounds.size.width, bounds.size.height) : undefined}
      onMouseMove={lens ? (e) => lens.move(e.pagePosition, e.position) : undefined}
      onMouseEnter={hover ? () => hover.set(true) : undefined}
      onMouseLeave={hover ? () => hover.set(false) : undefined}
      onPressDown={lens?.down}
      onPressUp={lens?.up}
      tooltip={!hasText() ? <ActionHint label={props.label} /> : undefined}
      style={[lens?.style, props.dialogLayout && !props.primary ? glass("dialogAction")
        : !lens && (props.primary || (!props.row && hasText())) ? glass("button") : undefined]}
      activeStyle={props.dialogLayout && !props.primary ? glass("dialogActionPressed") : undefined}
      class={
        base + (props.dialogLayout === "row" ? "flex-1 min-w-0 " : props.dialogLayout === "column" ? "self-stretch " : "") +
        (props.row
          ? (props.wrapLabel ? "min-h-7 " : "h-7 ") + "min-w-0 gap-2 px-2 "
          : hasText()
            ? "min-h-7 justify-center gap-1 px-2 "
            : props.floating ? "h-9 w-9 justify-center " : "h-7 w-7 justify-center ") +
        (props.onGlass
          ? "rounded-full"
          : props.primary ? (props.destructive ? "bg-danger-fill" : "bg-primary")
          : props.selected ? "bg-sidebar-accent"
          : "hover:bg-accent active:bg-sidebar-accent")
      }
    >
      {lens && props.onGlass ? <PhotoLens large={props.floating} pressed={lens.held()} pointer={lens.pointer()} />
        : lens && !props.dialogLayout && !props.primary && !props.selected ? <GlassFace radius={14} pressed={lens.held()} pointer={lens.pointer()} /> : null}
      {hover ? <View importantForAccessibility="no-hide-descendants" style={{ pointerEvents: "none" }}
        class={"absolute inset-0 rounded-full transition-colors duration-150 " + (hover() ? "bg-black/5" : "bg-transparent")} /> : null}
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
                : props.filled
                  ? "primary"
                  : "foreground"
          }
        />
      ) : null}
      {hasText() ? (
        <Text
          class={
            (props.primary ? "text-primary-foreground" : "text-foreground") +
            " min-w-0 shrink text-xs " + (props.dialogLayout ? "text-center" : props.wrapLabel ? "" : "line-clamp-1")
          }
        >
          {props.shortLabel ?? props.label}
        </Text>
      ) : null}
      {props.count !== undefined ? (
        <View class="ml-auto min-w-5 items-center rounded-full bg-muted px-1">
          <Text testID={props.id ? props.id + "-count" : undefined} class="text-xs text-muted-foreground">{props.count}</Text>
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
  return <View class="absolute bottom-3 right-4 rounded-full" style={{
    zIndex:20, boxShadow:"0 3px 10px rgba(6,16,33,.28), 0 0 0 0.75px rgba(255,255,255,.43)"
  }}>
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
