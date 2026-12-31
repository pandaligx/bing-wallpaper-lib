import { colorScheme, platform, reduceMotion, signal, type ViewStyle } from "nsh";
import { Library } from "wallpaper-native";

// One material palette for desktop controls. The same lighting works with
// a compositor backdrop, a flat surface, and the native gallery's photo lens.
export const opaqueMaterials = signal(false);
export const desktopBackdrop = platform.os === "windows" && Library.systemBackdropAvailable() ? "popover"
  : platform.os === "macos" ? "sidebar" : "none";
export const glassMotion = {
  feedback: {transitionProperty: "colors", transitionDuration: 120, transitionTimingFunction: "ease-out"},
  lens: {stiffness: 480, damping: 34},
} as const;
export function feedback(): ViewStyle | undefined {
  return reduceMotion() ? undefined : glassMotion.feedback;
}
export const radius = { chip: 10, capsule: 14, group: 16, tray: 18, sheet: 20, alert: 26 } as const;
export const captionShade = {
  pointerEvents: "none" as const,
  backgroundImage: "linear-gradient(180deg, rgba(8,14,22,0), rgba(8,14,22,.74))",
};

function palette(night: boolean, solid: boolean) {
  const opaque = solid || desktopBackdrop === "none";
  const canvas = night ? "#1c2029" : "#eef2f8";
  const base = night ? "#2e343f" : "#fafcff";
  const border = night ? "#ffffff32" : "#30476c24";
  const lip = night ? "#ffffff4a" : "#fffffffa";
  const reverse = night ? "#a5caff19" : "#739dd11a";
  const shadow = night ? "#00000042" : "#293f681a";
  const cast = night ? "#00000054" : "#24386025";
  const mist = night ? "#343b47b0" : "#f9fcffb0";
  const neutral = night ? "#ffffff0e" : "#ffffff5c";
  const selected = night ? "#526071a8" : "#f9fbffca";
  const topLight = night ? "#f0f8ff1c" : "#ffffffaf";
  const blue = night ? "#0068bc" : "#005bb9";
  const lit = (start: string, end: string) =>
    `linear-gradient(158deg, ${start}, transparent 58%, ${end})`;
  const brighten = lit(topLight, reverse);
  const edge = `inset 0 1px 0 ${lip}, inset 0 0 0 0.75px ${border}`;
  const ridge = `${edge}, 0 1px 3px ${shadow}`;
  const rim = `inset 0 1px 0 ${lip}, inset 0 -1px 0 ${reverse}, inset 0 0 0 0.75px ${border}, 0 2px 5px ${shadow}`;
  const elevated = `${edge}, 0 6px 20px ${cast}, 0 1px 3px ${shadow}`;
  const accentEdge = night ? "#e2edff38" : "#39496926";
  const pressed = night ? "#ffffff31" : "#355e8b29";
  const hover = night ? "#ffffff1a" : "#416e9918";
  const pane = (tint: string, fallback: string, sides = ridge, gradient = brighten): ViewStyle => ({
    backgroundColor: solid ? fallback : tint,
    backgroundImage: solid ? undefined : gradient,
    boxShadow: solid ? `inset 0 0 0 1px ${border}` : sides,
  });
  const emphasis = (color: string) => pane(color, color,
    "inset 0 1px 0 #ffffff77, inset 0 0 0 1px #ffffff35, 0 2px 5px #17488229",
    "linear-gradient(173deg, #ffffff30, #ffffff03 53%, #85d9ff18)");
  const popupFill = night ? "#222937f7" : "#f8fbfff8";
  return {
    canvas: {
      backgroundColor: solid ? (night ? "#222225" : "#f5f5f7") :
        opaque ? canvas : night ? "#161b24c9" : "#edf3fac4",
      backgroundImage: solid ? undefined : night
        ? "linear-gradient(132deg, #a2cdff12, #a0bce900 44%, #78caff08)"
        : "linear-gradient(132deg, #ffffff75, #f9fdff09 48%, #abccf220)",
    },
    panel: pane(night ? "#cedfff0b" : "#ffffff54", base, `inset 0 0 0 0.75px ${border}`, lit(night ? "#ffffff08" : "#ffffff4d", "#92ccff05")),
    // Recycled cells share only a wash and two crisp highlights. No blur,
    // capture, per-cell animation or live shader on a moving collection.
    cell: { backgroundColor: solid ? base : night ? "#ffffff06" : "#ffffff39" },
    strip: pane(night ? "#e9f3ff10" : "#ffffff6e", base, edge),
    button: pane(mist, base),
    toolbar: pane(mist, base, rim),
    iconWell: pane(night ? "#edf5ff14" : "#ffffff77", base, edge),
    hover: {backgroundColor: hover},
    pressed: {backgroundColor: pressed},
    buttonHover: {backgroundColor: night ? "#55657bcb" : "#e6f4ffed"},
    buttonDown: {backgroundColor: night ? "#425670e3" : "#c9e4fff5"},
    actionHover: {backgroundColor: "#086cce"},
    actionDown: {backgroundColor: "#034e9c"},
    primary: emphasis(blue),
    danger: emphasis(night ? "#b32734" : "#ba2333"),
    dangerHover: {backgroundColor:"#cd3040"},
    dangerDown: {backgroundColor:"#9b1e2b"},
    openField: pane(night ? "#ffffff1a" : "#46587813", night ? "#424955" : "#e3e8ef",
      edge, lit(night ? "#ffffff11" : "#ffffff52", "#ffffff03")),
    selection: pane(selected, night ? "#485261" : "#f8fbff",
      `inset 0 1px 0 ${lip}, inset 0 0 0 0.75px ${accentEdge}, 0 1px 3px ${shadow}`,
      lit(night ? "#f3f8ff21" : "#ffffffb3", night ? "#c7d8f309" : "#dae5f516")),
    selectedHover: {backgroundColor: night ? "#586575" : "#f1f5fb"},
    selectedDown: {backgroundColor: night ? "#596779" : "#e2e8f0"},
    counter: {backgroundColor: solid ? (night ? "#373b41" : "#e7ebf1") : night ? "#d7e8ff13" : "#46638c11",
      boxShadow: night ? "inset 0 0 0 0.5px #dceaff22" : "inset 0 0 0 0.5px #405b821a" },
    selectedCount: {backgroundColor: night ? "#1b28394d" : "#ffffff91"},
    well: pane(night ? "#0e152147" : "#6883a511", night ? "#202531" : "#e7edf6",
      `inset 0 1px 2px ${shadow}, inset 0 0 0 0.75px ${border}, 0 1px 0 ${lip}`, lit("#ffffff0a",reverse)),
    field: pane(night ? "#383f4bb8" : "#fdffffad", base, ridge),
    floating: { ...pane(opaque ? base : mist, base, elevated), backdropFilter: opaque ? undefined : "blur(16px) saturate(145%)" },
    popup: { ...pane(opaque ? base : popupFill, base, elevated), backdropFilter: opaque ? undefined : "blur(16px) saturate(145%)" },
    dialog: pane(opaque ? base : night ? "#1f2736c9" : "#f4f8ffda", base, edge, lit(night ? "#e1f2ff2b" : "#ffffffae", night ? "#719ee414" : "#adcfff2b")),
    calendarBase: {backgroundColor: base},
    dialogShell: {backgroundColor: "transparent", boxShadow: night ? "0 10px 32px #00000061" : "0 10px 32px #1c335b33"},
    dialogAction: pane(night ? "#cce6ff20" : "#ffffff99", night ? "#414956" : "#e2e9f3"),
    scrim: { ...(!solid && {backdropFilter:"blur(9px)"}), backgroundColor: solid ? (night ? "#18181b" : "#55555a") : night ? "#050b154d" : "#15243638" },
    photoScrim: { ...(!solid && {backdropFilter:"blur(18px)"}), backgroundColor: solid ? (night ? "#18181b" : "#55555a") : night ? "#0e1219ac" : "#272f4279" },
    previewBar: pane(opaque ? base : night ? "#293243de" : "#f6faffde", base, rim),
    photoButton: {boxShadow: "inset 0 0 0 0.75px #ffffff77, 0 2px 7px #0911244a"},
    photoHover: {backgroundColor: "#030e222b"},
    photoDown: {backgroundColor: "#030e2240"},
    photoBadge: pane("#10203a88", "#263044", "inset 0 1px 0 #ffffff50, inset 0 0 0 0.75px #ffffff5c",lit("#ffffff24","#71bef725")),
    topButton: { boxShadow: "0 3px 10px #06102155, 0 0 0 0.8px #ffffff8a" },
    progressRail: { backgroundColor: night ? "#dceaff28" : "#27426122", boxShadow:`inset 0 1px 1px ${shadow}` },
    progressInk: { backgroundColor: night ? "#39b2ff" : "#0078da", backgroundImage: solid ? undefined : lit("#bfe9ff5c","#095fb732") },
    switchOff: pane(night ? "#737e91" : "#909fb3", night ? "#707d8e" : "#8795a7", `inset 0 1px 2px ${shadow}, 0 1px 0 ${lip}`, lit("#101d301e","#ffffff29")),
    switchOn: { backgroundColor: night ? "#31cb75" : "#12b65b", backgroundImage: solid ? undefined : lit("#d4fff32c","#007f560e") },
    thumb: {boxShadow: "inset 0 0 0 0.75px #ffffffcc, 0 1px 3px #00000042", backgroundImage: solid ? undefined : lit("#ffffffc2", "#b1dbff26") },
  } satisfies Record<string, ViewStyle>;
}

const tones = [palette(false,false), palette(true,false), palette(false,true), palette(true,true)];
export type Material = keyof typeof tones[number];
export function glass(part: Material): ViewStyle {
  return tones[(opaqueMaterials() ? 2 : 0) + (colorScheme() === "dark" ? 1 : 0)][part];
}

// Follow the pointer only over the active control. Quantizing avoids work for
// sub-pixel motion and keeps the number of native gradient resources bounded.
const reflections = new Map<number,ViewStyle>();
export function reflection(x: number, y: number): ViewStyle {
  const col = Math.round(Math.max(0, Math.min(x, 1)) * 16);
  const row = Math.round(Math.max(0, Math.min(y, 1)) * 4);
  const night = colorScheme() === "dark";
  const key = col + row * 17 + (night ? 85 : 0);
  let style = reflections.get(key);
  if (!style) {
    style = {backgroundImage: `radial-gradient(circle at ${col*6.25}% ${row*25}%, ${night ? "#d2edff26" : "#ffffff69"}, transparent 78%)`};
    reflections.set(key, style);
  }
  return style;
}
