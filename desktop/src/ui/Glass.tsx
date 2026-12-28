import { colorScheme, context, createMotion, effect, platform, reduceMotion, shadersAvailable, Shader, signal, View, windowSize } from "nsh";
import type { MouseEvent, ViewStyle } from "nsh";
import type { JSX } from "nsh";
import { Dialog, Toolbar, type DialogProps } from "nsh/base";
import { uiFontSize } from "../preferences";

import { feedback, glass, opaqueMaterials, radius as radii, reflection } from "./GlassTheme";
export { captionShade, desktopBackdrop, feedback, glass, glassMotion, opaqueMaterials } from "./GlassTheme";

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

export const popupClass = "rounded-xl";
export const dialogClass = "m-auto self-center";
export function GlassDialog(props: DialogProps & { accessibilityLabel: string }) {
  useDialogBackdrop(8, () => props.open !== false);
  const alert = () => props.role === "alertdialog";
  const radius = () => alert() ? radii.alert : radii.sheet;
  return <Dialog {...props} animation={reduceMotion() ? "none" : props.animation ?? "fade"} style={[
    alert() ? { width: Math.min(300 * uiFontSize() / 12, windowSize().width - 32) } : undefined,
    props.style, { ...glass("dialogShell"), borderRadius: radius() },
  ]}>
    <GlassFace radius={radius()} finish="dialog" refraction={false} />
    {props.children}
  </Dialog>;
}
// Let Select lay out its native title. A flex-auto Text from renderItem
// stretches to the row height but still draws on the first baseline.
export const menuItemClass = "min-h-7 justify-center rounded-lg px-2 text-xs text-foreground hover:bg-foreground/5 focus:bg-foreground/10 selected:bg-foreground/10 active:bg-foreground/15 focus-visible:ring-1 focus-visible:ring-muted-foreground/25";
export const GlassGroup = context(false);
export function gleam() {
  let width = 1, height = 1;
  const point = signal<[number, number] | null>(null);
  const reset = () => point.set(null);
  function move(event: MouseEvent) {
    if (opaqueMaterials() || reduceMotion()) return;
    const x = Math.round(16 * Math.min(1, Math.max(0, event.position.x / width))) / 16;
    const y = Math.round(4 * Math.min(1, Math.max(0, event.position.y / height))) / 4;
    const p = point();
    if (!p || x !== p[0] || y !== p[1]) point.set([x, y]);
  }
  function size(w:number,h:number) { width=Math.max(1,w); height=Math.max(1,h); }
  return { size, move, reset, point };
}

export function Highlight(props: { point: [number, number] | null; radius?: number }) {
  return <If when={!opaqueMaterials() && !reduceMotion() ? props.point : null}>
    {(p) => <View importantForAccessibility="no-hide-descendants" class="absolute inset-0"
      style={{ pointerEvents:"none", borderRadius:props.radius ?? radii.capsule, ...reflection(p()[0],p()[1]) }} />}
  </If>;
}

// Select owns keyboard focus, popup state and accessibility. Its visual
// trigger keeps a single hit area, including the chevron and label.
export function GlassSelectTrigger(props: {
  id?: string; expanded: boolean; iconOnly?: boolean; width?: number; disabled?: boolean; children?: JSX.Element;
}) {
  const grouped = GlassGroup();
  const light = !grouped ? gleam() : undefined;
  return <View testID={props.id}
    class={"h-7 min-w-0 flex-row items-center rounded-full " +
      (props.iconOnly ? "w-7 justify-center" : "gap-1 pl-3 pr-2")}
    style={[props.expanded ? glass("openField") : grouped ? undefined : glass("field"),
      props.width ? {width:props.width} : undefined, feedback()]}
    hoverStyle={props.disabled || props.expanded ? undefined : glass(grouped ? "hover" : "buttonHover")}
    activeStyle={props.disabled ? undefined : glass("pressed")}
    onLayout={light ? ({bounds}) => light.size(bounds.size.width, bounds.size.height) : undefined}
    onMouseMove={props.disabled ? undefined : light?.move} onMouseLeave={light?.reset}>
    {light ? <Highlight point={props.disabled ? null : light.point()} /> : null}
    {props.children}
  </View>;
}

// The card already supplies the surface for its actions. A second layer of
// inset shadows and gradients on every visible row exceeds the high-Hz budget.
// Keep the same toolbar semantics, hit boxes, focus and hover feedback.
export function GlassToolbar(props: {
  label: string; compact?: boolean; titlebar?: boolean; id?: string; children?: JSX.Element;
}) {
  const light = props.compact || props.titlebar ? undefined : gleam();
  return <Toolbar testID={props.id} accessibilityLabel={props.label}
      class={"h-7 shrink-0 flex-row items-center rounded-full " + (props.titlebar ? "gap-1 px-1" : props.compact ? "gap-1" : "self-start px-1")}
      style={light ? glass("toolbar") : undefined}
      onLayout={light ? ({bounds}) => light.size(bounds.size.width,bounds.size.height) : undefined}
      onMouseMove={light?.move} onMouseLeave={light?.reset}>
    {light ? <Highlight point={light.point()} /> : null}
    <GlassGroup.Provider value={true}>{props.children}</GlassGroup.Provider>
  </Toolbar>;
}

// Kelvin Zhang's marked-backdrop optics and rimMap, ported from Glisse 1.0.2
// src/internal/{optics,refraction,lens}.ts. See glisse-LICENSE.txt.
function lensProgram(surface: "backdrop" | "rim" | "thumb" | "slider") {
  const optics = surface === "slider" ? { depth: 0.3, bend: 2.6, zoom: 1.08, dispersion: -0.08 }
    : surface === "thumb" ? { depth: 0.35, bend: 0.6, zoom: 0.8, dispersion: 0.10 } : undefined;
  return `
struct Uniforms { radius: f32, shine: f32, saturation: f32, gain: f32, pressure: f32, pointer: vec2f, tint: vec4f, edge: vec4f }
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
  ${surface === "rim" ? "let seen = vec4f(0.0);" : `var seen = sample_backdrop(base);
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
const rimLens = lensProgram("rim");
const thumbLens = lensProgram("thumb");
const sliderLens = lensProgram("slider");

type Finish = "float" | "clear" | "dialog" | "thumb" | "slider";
export function GlassFace(props: { radius: number; finish: Finish; pressed?: boolean; pointer?: [number, number]; id?: string; refraction?: boolean }) {
  const night = () => colorScheme() === "dark";
  // Floating gallery controls first mount during scrolling. Keep their blur,
  // tint, moving highlight and rim on the existing Direct2D device so that
  // revealing a button cannot initialize a second GPU renderer mid-gesture.
  const nativeOverlay = () => platform.os === "windows" && props.finish === "float";
  const isThumb = () => props.finish === "thumb" || props.finish === "slider";
  const fill = () => {
    switch (props.finish) {
      case "float": return props.pressed ? "#101927be" : "#111e32a6";
      case "clear": return props.pressed ? "#1520339e" : "#12203984";
      default: return "#00000000";
    }
  };
  const blur = () => props.finish === "slider" ? 0.3 : props.finish === "thumb" ? 1 : props.finish === "clear" ? 4 : 9;
  const fallback = () => props.finish === "dialog" ? {} : isThumb() ? glass("thumb") : glass("photoBadge");
  return (
    <View class="absolute inset-0" importantForAccessibility="no-hide-descendants"
      style={{ ...(props.finish === "dialog" ? glass("dialog") : {}), borderRadius: props.radius, pointerEvents: "none",
        backdropFilter: opaqueMaterials() || props.finish === "dialog" || platform.os === "linux" ? undefined : `blur(${blur()}px)` }}>
      <If when={!nativeOverlay() && !opaqueMaterials() && props.radius > 0 && shadersAvailable()} else={
        <View testID={props.id} class="absolute inset-0" style={{
          borderRadius: props.radius, ...fallback(),
          ...(nativeOverlay() && !opaqueMaterials() ? { backgroundColor: fill() } : {}),
        }}>
          <Highlight radius={props.radius} point={nativeOverlay() ? props.pointer ?? null : null} />
        </View>
      }>
        <Shader source={props.refraction === false ? rimLens : props.finish === "slider" ? sliderLens : props.finish === "thumb" ? thumbLens : lensSource} class="absolute inset-0" style={{ borderRadius: props.radius }}
          uniforms={{ radius: props.radius, saturation: props.finish === "thumb" ? 1.45 : 1.5, gain: 1,
            shine: isThumb() ? 0.9 : props.finish === "dialog" ? 0.56 : 0.78,
            pressure: props.pressed ? 1 : 0, pointer: props.pointer ?? [0.5, 0.5],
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
