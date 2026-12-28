import { colorScheme, createMotion, effect, platform, reduceMotion, shadersAvailable, Shader, signal, View, windowSize } from "nsh";
import type { ViewStyle } from "nsh";
import type { JSX } from "nsh";
import { Dialog, Toolbar, type DialogProps } from "nsh/base";
import { uiFontSize } from "../preferences";

// Shared native treatment. Liquid Glass UI's single light source, frosted
// controls and stronger floating surfaces, with Glisse's optical profile.
// Keep each recipe immutable so recycled gallery cells share their decorations.
function materials(dark: boolean) {
  const edge = dark ? "rgba(255,255,255,.13)" : "rgba(0,0,0,.08)";
  const tint = dark ? "rgba(255,255,255,.09)" : "rgba(0,0,0,.045)";
  const raised = dark
    ? "inset 0 1px 0 rgba(255,255,255,.18), 0 4px 14px rgba(0,0,0,.30)"
    : "inset 0 1px 0 rgba(255,255,255,.86), 0 4px 14px rgba(25,36,56,.13)";
  return {
    canvas: { backgroundColor: dark ? "#1d2026" : "#f2f5f9" },
    panel: { backgroundColor: tint, boxShadow: `inset 0 0 0 0.5px ${edge}` },
    cell: { backgroundColor: "transparent" },
    progressRail: { backgroundColor: dark ? "rgba(255,255,255,.10)" : "rgba(0,0,0,.10)" },
    progressInk: { backgroundColor: dark ? "#0091ff" : "#0088ff" },
    button: { boxShadow: `inset 0 0 0 0.5px ${edge}` },
    switchOff: { backgroundColor: dark ? "rgba(235,235,245,.3)" : "rgba(59,59,66,.3)" },
    switchOn: { backgroundColor: dark ? "#30d158" : "#34c759" },
    dialogAction: { backgroundColor: dark ? "rgba(255,255,255,.15)" : "rgba(0,0,0,.10)" },
    dialogActionPressed: { backgroundColor: dark ? "rgba(255,255,255,.24)" : "rgba(0,0,0,.17)" },
    well: { boxShadow: `inset 0 0 0 0.5px ${edge}` },
    field: { boxShadow: dark
      ? "inset 0 2px 5px rgba(0,0,0,.14), 0 0 0 0.5px rgba(255,255,255,.16), 0 1px 2px rgba(0,0,0,.18)"
      : "inset 0 2px 5px rgba(70,70,80,.04), 0 0 0 0.5px rgba(0,0,0,.12), 0 1px 2px rgba(0,0,0,.07)" },
    thumb: { boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,.70), 0 1px 3px rgba(0,0,0,.22)" },
    floating: { boxShadow: raised, backdropFilter: "blur(16px) saturate(150%)",
      backgroundColor: dark ? "rgba(36,42,53,.72)" : "rgba(252,254,255,.74)" },
    // Native menus can live above the photo compositor. Keep labels legible
    // even when that overlay cannot sample the blurred photo behind it.
    popup: { backdropFilter: "blur(16px) saturate(150%)", boxShadow: raised,
      backgroundColor: dark ? "rgba(32,36,44,.975)" : "rgba(248,250,253,.978)" },
    scrim: { backdropFilter: "blur(8px)", backgroundColor: "rgba(0,0,0,.24)" },
    photoScrim: { backdropFilter: "blur(18px)", backgroundColor: dark ? "rgba(15,15,17,.68)" : "rgba(56,56,60,.46)" },
  } satisfies Record<string, ViewStyle>;
}
const light = materials(false), dark = materials(true);
type Material = keyof typeof light;
export const opaqueMaterials = signal(false);
// GTK puts dialog content in a separate overlay. Blur the page widget beneath
// it and retain the strongest remaining blur when stacked dialogs close.
const gtkBackdrops = new Map<symbol, number>();
export const windowBlurRadius = signal(0);
let blurQueued = false;
function refreshBackdrop() {
  // A nested dialog may replace another in the same render. Commit only the
  // final maximum to GTK so it never paints the background clear in between.
  if (blurQueued) return;
  blurQueued = true;
  void Promise.resolve().then(() => {
    blurQueued = false;
    windowBlurRadius.set(Math.max(0, ...gtkBackdrops.values()));
  });
}
export function useDialogBackdrop(radius: number, open: () => boolean = () => true) {
  if (platform.os !== "linux") return;
  const owner = Symbol();
  effect(() => {
    if (!open() || opaqueMaterials()) return;
    gtkBackdrops.set(owner, radius);
    refreshBackdrop();
    return () => { gtkBackdrops.delete(owner); refreshBackdrop(); };
  });
}

export function glass(part: Material): ViewStyle {
  const night = colorScheme() === "dark";
  const surface = (night ? dark : light)[part];
  if (!opaqueMaterials()) return surface;
  if (part === "canvas") return { backgroundColor: night ? "#222225" : "#f5f5f7" };
  if (part === "photoScrim" || part === "scrim") return { backgroundColor: night ? "#18181b" : "#55555a" };
  if (part === "popup" || part === "floating" || part === "panel") return { backgroundColor: night ? "#303033" : "#fafafc" };
  return surface;
}
export const popupClass = "rounded-xl border border-border";
export const dialogClass = "m-auto self-center " + popupClass;
export function GlassDialog(props: DialogProps & { accessibilityLabel: string }) {
  useDialogBackdrop(8, () => props.open !== false);
  const alert = () => props.role === "alertdialog";
  const radius = () => alert() ? 26 : 20;
  const shadow = () => colorScheme() === "dark" ? "0 8px 22px rgba(0,0,0,.30)" : "0 8px 22px rgba(25,25,35,.14)";
  return <Dialog {...props} style={[
    alert() ? { width: Math.min(300 * uiFontSize() / 12, windowSize().width - 32) } : undefined,
    props.style, { backgroundColor: "transparent", borderRadius: radius(), boxShadow: shadow() },
  ]}>
    <GlassFace radius={radius()} finish="dialog" refraction={false} />
    {props.children}
  </Dialog>;
}
export const menuItemClass = "min-h-7 justify-center rounded-lg px-2 hover:bg-accent focus:bg-accent selected:bg-sidebar-accent";
const toolbarCapsule = "h-7 shrink-0 flex-row items-center rounded-full px-1";
export function GlassToolbar(props: { label: string; plain?: boolean; children?: JSX.Element }) {
  return <Toolbar accessibilityLabel={props.label} class={props.plain ? "gap-1" : toolbarCapsule + " self-start"}>
    <If when={!props.plain}><GlassFace finish="field" radius={14} onCanvas /></If>
    {props.children}
  </Toolbar>;
}
export const captionShade = {
  pointerEvents: "none" as const,
  backgroundImage: "linear-gradient(180deg, rgba(8,14,22,0), rgba(8,14,22,.74))",
};

// Kelvin Zhang's marked-backdrop optics and rimMap, ported from Glisse 1.0.2
// src/internal/{optics,refraction,lens}.ts. See glisse-LICENSE.txt.
function lensProgram(surface: "backdrop" | "canvas" | "rim" | "thumb" | "slider") {
  const optics = surface === "slider" ? { depth: 0.3, bend: 2.6, zoom: 1.08, dispersion: -0.08 }
    : surface === "thumb" ? { depth: 0.35, bend: 0.6, zoom: 0.8, dispersion: 0.10 } : undefined;
  return `
struct Uniforms { radius: f32, shine: f32, saturation: f32, gain: f32, pressure: f32, pointer: vec2f, tint: vec4f, edge: vec4f, ground: vec4f }
fn shade(uv: vec2f) -> vec4f {
  let halfBox = max(nsh.size * 0.5, vec2f(0.5));
  let shorter = min(halfBox.x, halfBox.y);
  let radius = min(uniforms.radius, shorter);
  let depth = min(shorter * ${optics?.depth ?? "0.6"}, 36.0);
  let point = (uv * 2.0 - 1.0) * halfBox;
  let q = abs(point) - halfBox + radius;
  let edge = length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - radius;
  let corner = abs(point) - halfBox + min(max(radius, depth), shorter);
  var normal = select(vec2f(0.0, sign(point.y)), vec2f(sign(point.x), 0.0), corner.x > corner.y);
  if (all(corner > vec2f(0.0))) { normal = sign(point) * normalize(corner); }
  let x = clamp(-edge / max(depth, 0.001), 0.0, 1.0);
  let pull = depth * ${optics?.bend ?? "1.0"} * (1.0 - sqrt((2.0 - x) * x));
  let offset = normal * pull / (2.0 * halfBox);
  let base = ${optics ? `vec2f(0.5) + (uv - vec2f(0.5)) / ${optics.zoom}` : "uv"} - offset;
  let dispersion = ${optics?.dispersion ?? "0.12"};
  let spread = offset * dispersion;
  ${surface === "rim" ? "let seen = vec4f(0.0);" : surface === "canvas" ? "let seen = uniforms.ground;" : `var seen = sample_backdrop(base);
  if (pull * abs(dispersion) * nsh.scale > 0.2) {
    let a = sample_backdrop(base + spread);
    let b = sample_backdrop(base + spread * 0.6667);
    let c = sample_backdrop(base + spread * 0.3333);
    let e = sample_backdrop(base - spread * 0.3333);
    let f = sample_backdrop(base - spread * 0.6667);
    let g = sample_backdrop(base - spread);
    seen = vec4f((a.r + b.r*0.6667 + c.r*0.3333)*0.5,
      (b.g*0.3333 + c.g*0.6667 + seen.g + e.g*0.6667 + f.g*0.3333)/3.0,
      (e.b*0.3333 + f.b*0.6667 + g.b)*0.5, seen.a);
  }`}
  let gained = min(seen.rgb * uniforms.gain, vec3f(1.0));
  let grey = dot(gained, vec3f(0.2126, 0.7152, 0.0722));
  let saturated = clamp(mix(vec3f(grey), gained, uniforms.saturation), vec3f(0.0), vec3f(1.0));
  let glass = mix(saturated, uniforms.tint.rgb, uniforms.tint.a);
  // A bright upper rim and a fainter opposing reflection. No per-frame
  // animation or additional backdrop pass is needed for an idle surface.
  let lightDir = normalize(vec2f(-0.52, -0.86) + (uniforms.pointer - vec2f(0.5)) * 0.42);
  let facing = dot(normal, lightDir);
  let inward = max(-edge, 0.0);
  let along = inward / (1.45 * sqrt(max(0.6, abs(facing))));
  let cover = clamp(0.5 - edge * nsh.scale, 0.0, 1.0);
  ${optics ? `let line = clamp(1.0 + edge / 1.5, 0.0, 1.0);
  let glow = clamp(1.0 + edge / max(1.5, shorter * 0.14), 0.0, 1.0);
  let light = dot(normal, vec2f(-0.7071));
  let lit = uniforms.shine * (0.3 + 0.7 * max(max(light, 0.0), -0.6 * light)) * max(line * line, 0.45 * glow * glow);`
  : "let lit = uniforms.shine * (0.18 + 0.82 * max(facing, -0.48 * facing)) * max(0.0, 1.0 - pow(along, 1.5));"}
  let halfPixel = 0.5 / nsh.scale;
  let lined = clamp((min(0.5, -edge + halfPixel) - max(0.0, -edge - halfPixel)) * nsh.scale, 0.0, 1.0);
  let bordered = mix(glass, uniforms.edge.rgb, uniforms.edge.a * lined);
  let distance = length((uv - uniforms.pointer) * nsh.size) / 180.0;
  let spot = select(mix(0.2, 0.07, distance / 0.55), 0.07 * max(0.0, (1.0-distance)/0.45), distance >= 0.55);
  let glint = spot * uniforms.pressure;
  ${surface === "rim" ? `// No optical readback over an already frosted modal. Composite its Glisse
  // rim, edge and tint over the native filtered scene.
  let edgeAlpha = uniforms.edge.a * lined;
  let shine = glint + lit * (1.0 - glint);
  let wash = uniforms.tint.a * (1.0 - edgeAlpha);
  let alpha = shine + (wash + edgeAlpha) * (1.0 - shine);
  let rgb = vec3f(shine) + (uniforms.tint.rgb * wash + uniforms.edge.rgb * edgeAlpha) * (1.0 - shine);
  return vec4f(rgb / max(alpha, 0.0001), cover * alpha);` : `if (seen.a < 0.001) {
    // An empty capture (such as an overlay's first frame) must reveal the
    // live scene until the compositor supplies its actual picture.
    return vec4f(uniforms.tint.rgb, cover * (glint + uniforms.tint.a * (1.0-glint)));
  }
  return vec4f(mix(bordered, vec3f(1.0), glint + lit * (1.0 - glint)), cover);`}
}`; }
export const lensSource = lensProgram("backdrop");
// Page toolbar capsules sit on the solid canvas, where all optical samples match.
const toolbarLens = lensProgram("canvas");
const rimLens = lensProgram("rim");
const thumbLens = lensProgram("thumb");
const sliderLens = lensProgram("slider");

type Finish = "float" | "clear" | "regular" | "field" | "dialog" | "thumb" | "slider";
export function GlassFace(props: { radius: number; finish?: Finish; pressed?: boolean; pointer?: [number, number]; id?: string; onCanvas?: boolean; refraction?: boolean }) {
  const night = () => colorScheme() === "dark";
  const isThumb = () => props.finish === "thumb" || props.finish === "slider";
  const fill = () => {
    switch (props.finish) {
      case "slider":
      case "thumb": return "#ffffff00";
      case "dialog": return night() ? "#171e2aa8" : "#f6faffb5";
      case "float": return props.pressed ? "#101927aa" : "#111e3299";
      case "clear": return props.pressed ? "#1520338c" : "#12203971";
      case "field": return props.pressed ? (night() ? "#96969666" : "#ececf0cc") : (night() ? "#6e6e6e59" : "#fcfcfc80");
      default: return props.pressed ? (night() ? "#4646469e" : "#ececf0d9") : (night() ? "#2828289e" : "#ffffff99");
    }
  };
  const blur = () => props.finish === "slider" ? 0.3 : props.finish === "thumb" ? 1 : props.finish === "clear" ? 4 : props.finish === "float" ? 9 : props.finish === "field" ? 5 : 18;
  const saturation = () => props.finish === "thumb" ? 1.45 : props.finish === "field" ? (night() ? 1.7 : 1.95) : 1.5;
  return (
    <View class="absolute inset-0" importantForAccessibility="no-hide-descendants"
      style={{ ...(props.finish === "field" ? glass("field") : {}), borderRadius: props.radius, pointerEvents: "none",
        backdropFilter: opaqueMaterials() || props.onCanvas ? undefined : `blur(${blur()}px)` }}>
      <If when={props.finish === "dialog" && !opaqueMaterials()}>
        <View class="absolute inset-0" style={{ borderRadius: props.radius, backgroundColor: fill(),
          backgroundImage: night()
            ? "linear-gradient(148deg, rgba(227,242,255,.12), rgba(220,234,255,.018) 47%, rgba(136,181,245,.055))"
            : "linear-gradient(148deg, rgba(255,255,255,.52), rgba(255,255,255,.09) 47%, rgba(163,201,255,.10))",
          boxShadow: night() ? "inset 0 0 0 0.5px rgba(255,255,255,.20)" : "inset 0 0 0 0.5px rgba(255,255,255,.55)" }} />
      </If>
      <If when={!opaqueMaterials() && props.radius > 0 && shadersAvailable()} else={
        <View testID={props.id} class="absolute inset-0" style={{ borderRadius: props.radius,
          backgroundColor: opaqueMaterials() ? (props.finish === "clear" || props.finish === "float" ? "#333338" : night() ? "#28282b" : "#f7f7fa")
            : isThumb() ? "#ffffff59" : props.finish === "dialog" ? "transparent" : fill() }} />
      }>
        <Shader source={props.refraction === false ? rimLens : props.onCanvas ? toolbarLens : props.finish === "slider" ? sliderLens : props.finish === "thumb" ? thumbLens : lensSource} class="absolute inset-0" style={{ borderRadius: props.radius }}
          uniforms={{ radius: props.radius, saturation: saturation(), gain: props.finish === "field" && night() ? 1.1 : 1,
            shine: isThumb() ? 0.9 : props.finish === "field" ? (night() ? 0.35 : 0.60) : props.finish === "dialog" ? 0.52 : 0.68,
            pressure: props.pressed ? 1 : 0, pointer: props.pointer ?? [0.5, 0.5],
            ground: (night() ? dark : light).canvas.backgroundColor,
            tint: props.finish === "dialog" ? "#00000000" : fill(), edge: night() ? "#ffffff14" : "#00000014" }} />
      </If>
    </View>
  );
}
export function PhotoLens(props: { large?: boolean; pressed?: boolean; pointer?: [number, number] }) {
  return <GlassFace radius={props.large ? 18 : 16} finish={props.large ? "float" : "clear"} pressed={props.pressed} pointer={props.pointer} />;
}

// Glisse press.ts integrates four damped springs. NSH owns their frame clock.
export function glassPress(allowStretch = true) {
  const held = signal(false);
  const pointer = signal<[number, number]>([0.5, 0.5]);
  const motion = createMotion({ initial: { scaleX: 1, scaleY: 1, translateX: 0, translateY: 0 } });
  let width = 28, height = 28;
  let origin: { x: number; y: number } | undefined;
  let touch = false;
  function target(sx: number, sy: number, x: number, y: number, down: boolean) {
    const stiffness = down ? (touch ? 515 : 417.6) : (touch ? 250 : 230);
    const damping = down ? (touch ? 27.3 : 29.2) : (touch ? 11.8 : 23.7);
    for (const [channel, value] of [[motion.scaleX, sx], [motion.scaleY, sy], [motion.translateX, x], [motion.translateY, y]] as const) {
      if (reduceMotion()) channel.set(channel === motion.scaleX || channel === motion.scaleY ? 1 : 0);
      else void channel.spring(value, { stiffness, damping });
    }
  }
  let lastLocal: { x: number; y: number } | undefined;
  function move(point?: { x: number; y: number }, local?: { x: number; y: number }) {
    if (local) lastLocal = local;
    if (!held()) { origin = point; return; }
    if (lastLocal) pointer.set([Math.min(1, Math.max(0, lastLocal.x / width)), Math.min(1, Math.max(0, lastLocal.y / height))]);
    const aspect = width / height, base = 1 + (touch ? 7 : 3) / Math.max(width, height);
    if (!allowStretch || !origin || !point) { target(base, base, 0, 0, true); return; }
    const dx = (point.x - origin.x) / aspect, dy = point.y - origin.y, length = Math.hypot(dx, dy);
    if (!length) { target(base, base, 0, 0, true); return; }
    const nx = dx / length, ny = dy / length;
    const rubber = 1 - 1 / (1 + length / height / (5 * aspect));
    const stretch = 1 + (6 / height) * rubber * Math.abs(Math.abs(nx) - Math.abs(ny));
    const horizontal = Math.abs(nx) > Math.abs(ny);
    target(base * (horizontal ? stretch : 1 / stretch), base * (horizontal ? 1 / stretch : stretch), nx * 8 * rubber, ny * 8 * rubber, true);
  }
  return {
    held, move, pointer,
    size(w: number, h: number) { width = Math.max(1, w); height = Math.max(1, h); },
    touchStart(point: { x: number; y: number }) { origin = point; touch = true; },
    down() { held.set(true); move(); },
    up() { held.set(false); pointer.set([0.5,0.5]); target(1, 1, 0, 0, false); origin = undefined; lastLocal = undefined; touch = false; },
    style: { transform: [{ translateX: motion.translateX }, { translateY: motion.translateY }, { scaleX: motion.scaleX }, { scaleY: motion.scaleY }] } satisfies ViewStyle,
  };
}
