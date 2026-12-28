// One shared WebGL2 context draws every glass control and copies the result into each control's
// own <canvas>, so a page full of controls never runs into the browser's GPU context limit.
//
// A view supplies its scene as a Canvas2D layer — `bg` (what sits beneath the glass:
// tracks, fills) — plus one lens in design units. The lens shader is a port of the hero
// slider's glass pass; it can lay a second layer over the glass, which no control has.
//
// Plain WebGL2, no dependencies. It was written on three.js (WebGPURenderer on its WebGL
// backend, the shader as a TSL node graph), and this draws the same pixels: FRAGMENT is the GLSL
// three made of that graph, statement for statement, with its variables given names.
import { HANDED_ON, LIGHT, stepSpring, type Spring } from '../../engine'
import type { LensState } from './physics'
import { glassTokens, hexToRgb, type GlassThemeName, type GlassTokens } from './tokens'

/** A part of a canvas: its left, top, right and bottom. */
export type Box = [number, number, number, number]

/** Paints on a cleared context, scaled to CSS px, reads nothing but its values, and returns the box it painted in. */
type Painter<T> = (ctx: CanvasRenderingContext2D, values: T) => Box

/** Paints the layer beneath the glass: the painter is called only when one of its values is not what it last was. */
export type GlassPaint = <T extends object>(painter: Painter<T>, values: T) => void

export type GlassViewSpec = {
  /** Canvas size in CSS px. */
  width: number
  height: number
  /** CSS px per design unit. */
  unit: number
  /** Advance animation; return true while anything still moves. */
  step?: (dt: number, reducedMotion: boolean) => boolean
  /**
   * Paint the layer with `paint`, and return the lens. A control from before `paint` (4.0.1), in a
   * project whose controls are not all of one version, paints on `bg` itself: that is cleared and
   * scaled to CSS px for it, and taken whole on every frame. `fg` is no longer shown.
   */
  draw: (bg: CanvasRenderingContext2D, fg: CanvasRenderingContext2D, tokens: GlassTokens, theme: GlassThemeName, paint: GlassPaint) => LensState
  /** Rim highlight leans toward the cursor. Off = fixed studio lighting. */
  cursorLight?: boolean
}

export type GlassViewHandle = {
  invalidate: () => void
  dispose: () => void
}

/** How long a lost context may take to come back (ms) before the controls show their CSS look. */
const GONE_AFTER = 1000

const SHADER_DPR_REF = 2.27 // device px per design unit of the hero slider on a typical laptop

type View = {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  spec: () => GlassViewSpec
  onGone: (gone: boolean) => void
  bgCanvas: HTMLCanvasElement
  bgTex: WebGLTexture | null
  /** The painter and the values `bgTex` was painted from (null: it has to be painted). */
  painted: unknown[] | null
  /** It paints on the layer itself, without `paint` (true until it has been seen to use it). */
  direct: boolean
  /** Where the painter painted, and where `bgTex` has changed since the canvas was last drawn (px of the canvas; null: nowhere). */
  inked: Box | null
  fresh: Box | null
  /** What its canvas was last drawn from: the shader's block, bit for bit (null: it has to be drawn), how far up the shared canvas it stood, and where the lens was (`reach`). */
  sent: Uint32Array | null
  low: number
  lens: Box
  /** The parts of its canvas this frame draws. */
  parts: Box[]
  u: ReturnType<typeof createUniforms>
  devW: number
  devH: number
  dpr: number
  dirty: boolean
  visible: boolean
  surface: string
  /** Last lens centre in design units, for aiming the cursor light. */
  lensX: number
  lensY: number
  /** Where the cursor light last pointed, in half degrees (9999 = nowhere yet). */
  aim: number
  /** Last lens half size in design units, as drawn (0 while it is hidden). */
  lensHx: number
  lensHy: number
  /** Pointer light (LIGHT in engine.ts): how bright, where from the lens centre (CSS px), and why. */
  light: { glow: Spring; x: number; y: number; press: boolean; key: boolean }
}

type Vec2 = [number, number]
type Vec3 = [number, number, number]
type Vec4 = [number, number, number, number]

/** What a view last asked the shader for. Lengths are in design units unless they say otherwise. */
function createUniforms() {
  return {
    size: [1, 1] as Vec2,
    unit: 1,
    devicePx: 1,
    blurShift: 0,
    center: [0, 0] as Vec2,
    half: [1, 1] as Vec2,
    radius: 1,
    bevel: 1,
    refract: 0,
    mag: 0,
    disp: 0,
    blurC: 0.35,
    blurE: 2.2,
    frost: 0,
    rim: 0.55,
    caustic: 0.08,
    inner: 0.1,
    topRefl: 0.3,
    shOp: 0.12,
    shSoft: 34,
    shOff: 22,
    stretch: [1, 1] as Vec2,
    shift: [0, 0] as Vec2,
    frostCenter: [0.98, 0.98, 0.99] as Vec3,
    frostEdge: [0.89, 0.89, 0.91] as Vec3,
    surface: [0.87, 0.87, 0.89] as Vec3,
    lensOn: 1,
    // Cursor light: direction from the lens to the pointer and its fade-in amount.
    lightDir: [0, -1] as Vec2,
    lightMix: 0,
    // Pointer light: its centre from the lens centre and its radius (design units), and how white.
    light: [0, 0, 1, 0] as Vec4,
  }
}

// The quad three's PlaneGeometry drew: two triangles that meet on the same diagonal, each corner
// with its place in the layers (v = 1 at the top).
const QUAD = new Float32Array([-1, 1, 0, 1, -1, -1, 0, 0, 1, 1, 1, 1, -1, -1, 0, 0, 1, -1, 1, 0, 1, 1, 1, 1])

const VERTEX = `#version 300 es
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

// Hero slider constants (params.ts), as they stand in the shader: centre flatness 1.4 (its
// inverse, 0.7142857142857143), normal strength 42, edge distortion 1.6, fresnel power 6, rim
// width 1.1. The engine darkens linear colour; on sRGB values the same factor is k^(1 / 2.2),
// the 0.45454545454545453 below. q… is the rounded box's distance, written out where it is used:
// ( length( max( q, 0 ) ) + min( max( q.x, q.y ), 0 ) ) - radius.
//
// Do not tidy this source. A GPU's compiler rounds by the shape of an expression: the same maths
// in helper functions, or the values as plain uniforms and not a block, came out one level of
// colour off in a few pixels of every thousand controls. As it stands it matches three's output
// on every pixel. (No backtick may appear in it: it is a template string,
// in pieces with its notes between them, so that those do not go to every visitor.)
//
// Two things were changed in it since, both where GLSL leaves the result undefined and some GPUs
// answer with a stray pixel: a squared value goes through abs() first (pow() of a negative base),
// and the slope under sdfDir is not normalized where it is ( 0, 0 ). On a GPU that drew them right
// the pixels are the same. perf/glsl/check.mjs finds such places.
const FRAGMENT =
  `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

layout( std140 ) uniform Lens {
  vec2 uSize;
  float uUnit;
  vec2 uCenter;
  vec2 uStretch;
  vec2 uHalf;
  float uRadius;
  float uBevel;
  float uRefract;
  vec2 uShift;
  float uMag;
  float uDisp;
  float uBlurC;
  float uBlurE;
  float uBlurShift;
  vec3 uSurface;
  float uTopRefl;
  vec3 uFrostCenter;
  vec3 uFrostEdge;
  float uFrost;
  float uInner;
  vec2 uLightDir;
  float uLightMix;
  float uDevicePx;
  float uRim;
  float uCaustic;
  vec4 uLight;
  float uLensOn;
  float uFgHide;
  float uShSoft;
  float uShOff;
  float uShOp;
};
uniform sampler2D uBack;
uniform sampler2D uFront;

in vec2 vUv;
out vec4 outColor;

vec2 px;
vec2 p;
vec2 st;
vec2 stBack;
vec4 baseTexel;
vec4 base;
vec2 local;
vec2 q;
float dist;
vec2 qH;
float h;
vec2 qHx;
vec2 qHy;
vec3 normal;
float depth;
float edge;
vec2 qDx;
vec2 qDy;
vec2 sdfSlope;
vec2 sdfDir;
vec2 refr;
vec2 origin;
vec2 magnified;
vec2 atG;
vec2 uvG;
float disp;
vec2 atR;
vec2 uvR;
vec2 stR;
float lod;
vec4 texelR;
vec2 uvGreen;
vec2 stG;
vec4 texelG;
vec2 atB;
vec2 uvB;
vec2 stB;
vec4 texelB;
vec3 glass;
float nx;
float up;
float left;
float right;
float down;
float lightCos;
float facing;
vec3 rimCol;
float away;
float lean;
float rimW;
float aa;
float mask;
vec2 stFg;
vec2 stFront;
vec4 fgTexel;
vec4 fg;
vec2 qNear;
vec2 qFar;
float keep;
vec4 col;

void main() {
  px = ( vec2( vUv.x, ( 1.0 - vUv.y ) ) * uSize );
  p = ( px / vec2( uUnit ) );
  st = vec2( vUv.x, vUv.y );
  stBack = st;
  baseTexel = texture( uBack, stBack );
  base = baseTexel;

` +
  // The lens: this pixel from its centre, and how far outside its edge (negative inside)
  `  local = ( ( p - uCenter ) / uStretch );
  q = ( ( abs( local ) - uHalf ) + vec2( uRadius ) );
  dist = ( ( length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 ) ) - uRadius );

` +
  // Surface normal from the bevel height field (0 at the rim, 1 across the flat middle)
  `  qH = ( ( abs( local ) - uHalf ) + vec2( uRadius ) );
  h = sqrt( ( 1.0 - pow( ( 1.0 - pow( clamp( ( ( - ( ( length( max( qH, 0.0 ) ) + min( max( qH.x, qH.y ), 0.0 ) ) - uRadius ) ) / uBevel ), 0.0, 1.0 ), 0.7142857142857143 ) ), 2.0 ) ) );
  qHx = ( ( abs( ( local + vec2( 1.25, 0.0 ) ) ) - uHalf ) + vec2( uRadius ) );
  qHy = ( ( abs( ( local + vec2( 0.0, 1.25 ) ) ) - uHalf ) + vec2( uRadius ) );
  normal = normalize( vec3( ( - ( ( vec2( ( sqrt( ( 1.0 - pow( ( 1.0 - pow( clamp( ( ( - ( ( length( max( qHx, 0.0 ) ) + min( max( qHx.x, qHx.y ), 0.0 ) ) - uRadius ) ) / uBevel ), 0.0, 1.0 ), 0.7142857142857143 ) ), 2.0 ) ) ) - h ), ( sqrt( ( 1.0 - pow( ( 1.0 - pow( clamp( ( ( - ( ( length( max( qHy, 0.0 ) ) + min( max( qHy.x, qHy.y ), 0.0 ) ) - uRadius ) ) / uBevel ), 0.0, 1.0 ), 0.7142857142857143 ) ), 2.0 ) ) ) - h ) ) / vec2( 1.25 ) ) * vec2( 42.0 ) ) ), 1.0 ) );
  depth = clamp( ( 1.0 - h ), 0.0, 1.0 );
  edge = smoothstep( ( uBevel * 0.35 ), 0.0, ( - dist ) );
  qDx = ( ( abs( ( local + vec2( 1.25, 0.0 ) ) ) - uHalf ) + vec2( uRadius ) );
  qDy = ( ( abs( ( local + vec2( 0.0, 1.25 ) ) ) - uHalf ) + vec2( uRadius ) );
` +
  // On the diagonal of a box's flat middle a step to either side leaves the distance as it was:
  // the slope is ( 0, 0 ), and normalize() of that is not a number, which some GPUs draw as a
  // stray pixel. There the glass is flat, so it faces nowhere. Every other pixel is as it was.
  `  sdfSlope = vec2( ( ( ( length( max( qDx, 0.0 ) ) + min( max( qDx.x, qDx.y ), 0.0 ) ) - uRadius ) - dist ), ( ( ( length( max( qDy, 0.0 ) ) + min( max( qDy.x, qDy.y ), 0.0 ) ) - uRadius ) - dist ) );
  sdfDir = ( dot( sdfSlope, sdfSlope ) > 0.0 ) ? normalize( sdfSlope ) : vec2( 0.0 );

` +
  // Refraction with chromatic dispersion; the layers are read where nothing was drawn as the
  // surface the control sits on
  `  refr = ( - ( ( sdfDir * vec2( uRefract ) ) * vec2( pow( edge, 1.6 ) ) ) );
  origin = ( uCenter + uShift );
  magnified = ( local * vec2( ( 1.0 / ( ( uMag * h ) + 1.0 ) ) ) );
  atG = ( ( ( origin + magnified ) + refr ) * vec2( uUnit ) );
  uvG = clamp( vec2( ( atG.x / uSize.x ), ( 1.0 - ( atG.y / uSize.y ) ) ), vec2( 0.0005, 0.0005 ), vec2( 0.9995, 0.9995 ) );
  disp = ( uDisp * 0.35 );
  atR = ( ( ( origin + magnified ) + ( refr * vec2( ( disp + 1.0 ) ) ) ) * vec2( uUnit ) );
  uvR = clamp( vec2( ( atR.x / uSize.x ), ( 1.0 - ( atR.y / uSize.y ) ) ), vec2( 0.0005, 0.0005 ), vec2( 0.9995, 0.9995 ) );
  stR = uvR;
  lod = max( ( mix( uBlurC, uBlurE, pow( edge, 1.3 ) ) + uBlurShift ), 0.0 );
  texelR = textureLod( uBack, stR, lod );
  uvGreen = uvG;
  stG = uvGreen;
  texelG = textureLod( uBack, stG, lod );
  atB = ( ( ( origin + magnified ) + ( refr * vec2( ( 1.0 - disp ) ) ) ) * vec2( uUnit ) );
  uvB = clamp( vec2( ( atB.x / uSize.x ), ( 1.0 - ( atB.y / uSize.y ) ) ), vec2( 0.0005, 0.0005 ), vec2( 0.9995, 0.9995 ) );
  stB = uvB;
  texelB = textureLod( uBack, stB, lod );
  glass = vec3( ( texelR.xyz + ( vec3( ( 1.0 - texelR.w ) ) * uSurface ) ).x, ( texelG.xyz + ( vec3( ( 1.0 - texelG.w ) ) * uSurface ) ).y, ( texelB.xyz + ( vec3( ( 1.0 - texelB.w ) ) * uSurface ) ).z );

` +
  // Top reflection
  `  nx = ( local.x / uHalf.x );
  glass = ( glass * pow( clamp( ( vec3( 1.0 ) - ( vec3( 1.0, 1.0, 0.72 ) * vec3( ( ( ( ( smoothstep( 0.75, -0.05, ( local.y / uHalf.y ) ) * ( ( nx * -0.12 ) + 1.0 ) ) * uTopRefl ) * 0.6 ) + 0.02 ) ) ) ), vec3( 0.0 ), vec3( 1.0 ) ), vec3( 0.45454545454545453 ) ) );

` +
  // Frosted resting state
  `  glass = mix( glass, mix( uFrostCenter, uFrostEdge, pow( depth, 1.6 ) ), uFrost );

` +
  // Inner shading
  `  up = clamp( ( - sdfDir.y ), 0.0, 1.0 );
  left = clamp( ( - sdfDir.x ), 0.0, 1.0 );
  right = clamp( sdfDir.x, 0.0, 1.0 );
  down = clamp( sdfDir.y, 0.0, 1.0 );
  glass = ( glass * vec3( pow( clamp( ( 1.0 - ( ( ( smoothstep( ( uBevel * -0.19 ), ( uBevel * -0.024 ), dist ) * ( ( ( up + ( left * 0.6 ) ) + ( right * 0.3 ) ) + ( down * 0.15 ) ) ) * uInner ) * 2.2 ) ), 0.0, 1.0 ), 0.45454545454545453 ) ) );
  glass = ( glass * vec3( pow( clamp( ( 1.0 - ( ( ( smoothstep( ( uBevel * -0.73 ), ( uBevel * -0.13 ), dist ) * left ) * uInner ) * 2.0 ) ), 0.0, 1.0 ), 0.45454545454545453 ) ) );
  glass = ( glass * vec3( pow( clamp( ( 1.0 - ( ( ( exp( ( - pow( abs( ( ( dist + ( uBevel * 0.45 ) ) / ( uBevel * 0.26 ) ) ), 2.0 ) ) ) * ( ( ( ( right * 0.9 ) + ( up * 0.5 ) ) + ( left * 0.4 ) ) + ( down * 0.3 ) ) ) * uInner ) * 1.5 ) ), 0.0, 1.0 ), 0.45454545454545453 ) ) );

` +
  // Rim light + fresnel. With a pointer on the page the rim faces the cursor instead: a bright
  // lit side and a faint cool bounce on the far side, so the highlight drifts a little as the
  // cursor moves. Only lean the fixed studio lighting toward the cursor (0.4): a full swing
  // reads as fake.
  `  lightCos = dot( sdfDir, uLightDir );
  facing = clamp( lightCos, 0.0, 1.0 );
  rimCol = mix( vec3( 1.0, 1.0, 1.0 ), mix( vec3( 0.82, 0.9, 1.08 ), vec3( 1.2, 0.95, 0.78 ), smoothstep( 0.1, -0.5, nx ) ), ( down * 0.6 ) );
  away = clamp( ( - lightCos ), 0.0, 1.0 );
  lean = ( uLightMix * 0.4 );
  rimCol = mix( rimCol, vec3( 0.12, 0.6, 1.2 ), ( mix( left, away, lean ) * 0.85 ) );
  rimW = max( ( uDevicePx * 1.1 ), 1.0 );
  glass = ( glass + ( rimCol * vec3( ( ( ( smoothstep( ( rimW * 1.6 ), 0.0, abs( ( dist + ( rimW * 1.8 ) ) ) ) * mix( ( ( ( ( pow( right, 2.0 ) * exp( ( - pow( abs( ( local.y / 30.0 ) ), 2.0 ) ) ) ) * 0.9 ) + ( pow( down, 2.0 ) * 0.2 ) ) + ( pow( left, 2.0 ) * 0.55 ) ), ( ( pow( facing, 2.0 ) * 0.9 ) + ( pow( away, 2.0 ) * 0.55 ) ), lean ) ) * uRim ) + ( ( pow( clamp( ( 1.0 - normal.z ), 0.0, 1.0 ), 6.0 ) * mix( right, facing, lean ) ) * 0.02 ) ) ) ) );

` +
  // Caustic
  `  glass = ( glass + ( vec3( 1.0, 0.92, 0.86 ) * vec3( ( ( smoothstep( 0.72, 0.98, depth ) * down ) * uCaustic ) ) ) );

` +
  // Pointer light (LIGHT in engine.ts): white laid over the glass, strongest under the
  // pointer and falling off evenly to nothing at its radius.
  `  glass = mix( glass, vec3( 1.0, 1.0, 1.0 ), ( uLight.w * max( ( 1.0 - ( length( ( ( p - uCenter ) - uLight.xy ) ) / max( uLight.z, 0.001 ) ) ), 0.0 ) ) );

` +
  // The edge of the lens, one pixel soft
  `  aa = max( fwidth( dist ), 0.0001 );
  mask = ( smoothstep( aa, ( - aa ), dist ) * uLensOn );

` +
  // Foreground layer on top (optionally hidden inside the clear lens)
  `  stFg = vec2( vUv.x, vUv.y );
  stFront = stFg;
  fgTexel = texture( uFront, stFront );
  fg = ( fgTexel * vec4( ( 1.0 - ( ( mask * ( 1.0 - uFrost ) ) * uFgHide ) ) ) );

` +
  // Glass drop shadow (tight + ambient), kept close to the glass and faded at the canvas border
  `  qNear = ( ( abs( ( local - vec2( 0.0, uShOff ) ) ) - uHalf ) + vec2( uRadius ) );
  qFar = ( ( abs( ( local - vec2( 0.0, ( uShOff * 1.6 ) ) ) ) - uHalf ) + vec2( uRadius ) );
  keep = pow( clamp( ( 1.0 - ( ( clamp( ( ( ( ( ( 1.0 - smoothstep( -6.0, uShSoft, ( ( length( max( qNear, 0.0 ) ) + min( max( qNear.x, qNear.y ), 0.0 ) ) - uRadius ) ) ) * uShOp ) + ( ( 1.0 - smoothstep( -10.0, ( uShSoft * 1.5 ), ( ( length( max( qFar, 0.0 ) ) + min( max( qFar.x, qFar.y ), 0.0 ) ) - uRadius ) ) ) * uShOp ) ) * ( ( smoothstep( -0.1, 0.9, ( local.y / uHalf.y ) ) * 0.92 ) + 0.08 ) ) * smoothstep( -4.0, 14.0, dist ) ), 0.0, 0.85 ) * smoothstep( 0.0, 14.0, min( min( px.x, px.y ), min( ( uSize.x - px.x ), ( uSize.y - px.y ) ) ) ) ) * uLensOn ) ), 0.0, 1.0 ), 0.45454545454545453 );

` +
  // Outside the lens the backdrop under its shadow, inside it the glass, and the foreground over both
  `  col = ( fg + ( mix( vec4( ( base.xyz * vec3( keep ) ), ( base.w + ( ( 1.0 - base.w ) * ( 1.0 - keep ) ) ) ), vec4( clamp( glass, vec3( 0.0 ), vec3( 1.0 ) ), 1.0 ), mask ) * vec4( ( 1.0 - fg.w ) ) ) );
  outColor = max( vec4( col.xyz, col.w ), 0.0 );
}
`

/** The members of the shader's Lens block, as createUniforms() names them. (uFgHide stays 0: there is no foreground to hide.) */
const UNIFORMS = ['uSize', 'uUnit', 'uCenter', 'uStretch', 'uHalf', 'uRadius', 'uBevel', 'uRefract', 'uShift', 'uMag', 'uDisp', 'uBlurC', 'uBlurE', 'uBlurShift', 'uSurface', 'uTopRefl', 'uFrostCenter', 'uFrostEdge', 'uFrost', 'uInner', 'uLightDir', 'uLightMix', 'uDevicePx', 'uRim', 'uCaustic', 'uLight', 'uLensOn', 'uFgHide', 'uShSoft', 'uShOff', 'uShOp'] as const

/** A colour that is the same every time it is painted. (Others may not be: Highlight is the system's, and can change while the page is open.) */
const LASTING = /^(#[\da-f]+|rgba?\([\d\s.,/%]+\))$/i

/** The smallest box around both. */
const around = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
const area = ([left, top, right, bottom]: Box) => (right - left) * (bottom - top)

function makeLayer() {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 2
  return canvas
}

function themeOf(el: HTMLElement): GlassThemeName {
  // The nearest data-theme wins; otherwise a Tailwind/shadcn-style class="dark" on <html>.
  const scoped = el.closest('[data-theme]')?.getAttribute('data-theme')
  if (scoped) return scoped === 'dark' ? 'dark' : 'light'
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
}

function setVec3(u: Vec3, hex: string) {
  const [r, g, b] = hexToRgb(hex)
  u[0] = r
  u[1] = g
  u[2] = b
}

/** Canvas px per CSS px. */
const pixelRatio = () => Math.min(window.devicePixelRatio || 1, 2)

async function createRuntime(first?: GlassViewSpec) {
  const glCanvas = document.createElement('canvas')
  // Every size it is given later has the browser make its drawing buffer anew, one side at a
  // time. So it is born as large as the control that asked for it, or, for a small one, with
  // room for others like it.
  const wide = Math.round((first?.width ?? 1) * pixelRatio())
  const tall = Math.round((first?.height ?? 1) * pixelRatio())
  glCanvas.width = Math.max(wide, 256)
  glCanvas.height = wide > 256 ? tall : Math.max(tall, 256)
  const context = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false })
  if (!context) throw new Error('WebGL2 is not available')
  const gl = context
  /** How tall the part of it is that is drawn on, from the bottom: as tall as the tallest control so far. */
  let glH = 0
  /** A picture as large as that canvas, which controls are drawn in when a frame has several (`drawDue`), and the size it has. */
  let aside: WebGLFramebuffer
  let asideW = 0
  let asideH = 0
  let program: WebGLProgram
  let shaders: WebGLShader[]
  /** Whether the program has been asked for (`ready`). */
  let linked = false
  /** Where each member of the Lens block starts, in floats, and the block as it is sent. */
  let at: Record<(typeof UNIFORMS)[number], number>
  let block = new Float32Array(0)
  /** False between a lost context and its return: nothing is drawn. */
  let alive = false

  /** The program, the quad and the state every draw shares. Again after a lost context comes back. */
  function setUp() {
    // Asked for before anything is compiled: only then does Safari compile beside the page.
    gl.getExtension('KHR_parallel_shader_compile')
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!
      gl.shaderSource(sh, src)
      gl.compileShader(sh)
      return sh
    }
    shaders = [compile(gl.VERTEX_SHADER, VERTEX), compile(gl.FRAGMENT_SHADER, FRAGMENT)]
    program = gl.createProgram()!
    for (const sh of shaders) gl.attachShader(program, sh)
    gl.bindAttribLocation(program, 0, 'aPos')
    gl.bindAttribLocation(program, 1, 'aUv')
    gl.linkProgram(program)
    // Without it the compiling would wait for the next thing asked of the GPU.
    gl.flush()
    linked = false
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8)
    // The glass is opaque where it draws and the canvas is see-through elsewhere: nothing blends.
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    // Only what can have changed is drawn (`present`).
    gl.enable(gl.SCISSOR_TEST)
    // The layers are 2D canvases: top row at v = 1, colour already multiplied by alpha, untouched.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE)
    // The foreground: no control has one, so all of them share this one see-through texel.
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    gl.activeTexture(gl.TEXTURE0)
    aside = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, aside)
    const store = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, store)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, store)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    asideW = asideH = 0
  }
  setUp()
  alive = true

  /**
   * The program, asked for when the first control is about to be drawn and not before: anything
   * asked of it makes the page wait for its compiling, which goes on beside the page until then.
   * False: the context is lost (it may come back), or the shader does not link (the CSS look).
   */
  function ready() {
    if (linked) return true
    // A shader's own status is asked for only when linking fails (as in engine.ts).
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (gl.isContextLost()) return false
      for (const sh of shaders) if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) console.warn('[liquid-glass] control shader failed to compile', gl.getShaderInfoLog(sh))
      console.warn('Liquid glass renderer unavailable: the glass shader did not link')
      alive = false
      setGone(true)
      return false
    }
    linked = true
    gl.useProgram(program)
    const lens = gl.getUniformBlockIndex(program, 'Lens')
    gl.uniformBlockBinding(program, lens, 0)
    const offsets: number[] = gl.getActiveUniforms(program, gl.getUniformIndices(program, [...UNIFORMS])!, gl.UNIFORM_OFFSET)
    at = Object.fromEntries(UNIFORMS.map((name, i) => [name, offsets[i] / 4])) as typeof at
    block = new Float32Array(gl.getActiveUniformBlockParameter(program, lens, gl.UNIFORM_BLOCK_DATA_SIZE) / 4)
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, gl.createBuffer())
    gl.bufferData(gl.UNIFORM_BUFFER, block.byteLength, gl.DYNAMIC_DRAW)
    gl.uniform1i(gl.getUniformLocation(program, 'uBack'), 0)
    gl.uniform1i(gl.getUniformLocation(program, 'uFront'), 1)
    return true
  }

  /** Uploads a backdrop into its texture (made on first use), with its mipmaps for the blur. */
  function upload(tex: WebGLTexture | null, layer: HTMLCanvasElement) {
    if (!tex) {
      tex = gl.createTexture()
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    } else gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, layer)
    gl.generateMipmap(gl.TEXTURE_2D)
    return tex
  }

  /** The px of a view's canvas a box is in, with 3 to spare on each side (edges are smoothed): all of them if a side of it is no number. */
  function pxOf(v: View, left: number, top: number, right: number, bottom: number): Box {
    if (!Number.isFinite(left + top + right + bottom)) return [0, 0, v.devW, v.devH]
    const x = (at: number) => Math.min(Math.max(at, 0), v.devW)
    const y = (at: number) => Math.min(Math.max(at, 0), v.devH)
    return [x(Math.floor(left) - 3), y(Math.floor(top) - 3), x(Math.ceil(right) + 3), y(Math.ceil(bottom) + 3)]
  }

  /**
   * Where a view's lens shows: the lens itself, and the shadow of one that casts any, whose two
   * layers end uShSoft and 1.5 uShSoft away from it, let down by uShOff and 1.6 uShOff. Everywhere
   * else the shader gives the backdrop back as it is (its mask is 0 and keep is 1), wherever the lens is.
   */
  function reach(v: View): Box {
    const { center, half, stretch, unit, shOp, shSoft: soft, shOff: off } = v.u
    // (With a value that is no number the shader may draw anything anywhere; a shadow that is not soft has no end.)
    if (!block.every(Number.isFinite) || (shOp !== 0 && !(soft > 0))) return [0, 0, v.devW, v.devH]
    const out = (down: number) => (shOp === 0 ? 0 : Math.max(0, soft + down * off, 1.5 * soft + down * 1.6 * off))
    const wide = (half[0] + out(0)) * stretch[0]
    return pxOf(v, (center[0] - wide) * unit, (center[1] - (half[1] + out(-1)) * stretch[1]) * unit, (center[0] + wide) * unit, (center[1] + (half[1] + out(1)) * stretch[1]) * unit)
  }

  /** The `paint` of a view's spec: with the values it was last painted from, its texture has that picture already. */
  /** The layer beneath the glass, empty and scaled to CSS px. */
  function cleared(v: View) {
    const bg = v.bgCanvas.getContext('2d')!
    bg.setTransform(1, 0, 0, 1, 0, 0)
    bg.clearRect(0, 0, v.devW, v.devH)
    bg.setTransform(v.dpr, 0, 0, v.dpr, 0, 0)
    return bg
  }

  function paint<T extends object>(v: View, painter: Painter<T>, values: T) {
    if (!alive) return
    const from: unknown[] = [painter, ...Object.values(values)]
    const last = v.painted
    if (last && from.every((x, i) => Object.is(x, last[i]) && (typeof x !== 'string' || LASTING.test(x)))) return
    v.painted = from
    const [left, top, right, bottom] = painter(cleared(v), values)
    v.bgTex = upload(v.bgTex, v.bgCanvas)
    // The texture has changed where this was painted, and where the picture before it was.
    const inked = pxOf(v, left * v.dpr, top * v.dpr, right * v.dpr, bottom * v.dpr)
    v.fresh = around(v.inked ?? inked, inked)
    v.inked = inked
  }

  const views = new Set<View>()
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

  // The loop runs only while a control moves, a view is dirty or the cursor light changes;
  // at rest it stops completely, and whatever can change a control wakes it.
  let raf = 0
  const wake = () => {
    if (!raf) raf = requestAnimationFrame(tick)
  }

  // A lost context takes the program and every texture with it. When it comes back they are
  // made again and every view is drawn again; until then the canvases keep their last picture,
  // and a control that waits longer than GONE_AFTER shows its CSS look, which can still change.
  let gone = false
  let goneTimer = 0
  const setGone = (next: boolean) => {
    clearTimeout(goneTimer)
    if (gone === next) return
    gone = next
    for (const v of views) v.onGone(gone)
  }
  glCanvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    alive = false
    clearTimeout(goneTimer)
    goneTimer = window.setTimeout(() => setGone(true), GONE_AFTER)
  })
  glCanvas.addEventListener('webglcontextrestored', () => {
    for (const v of views) {
      v.bgTex = v.painted = v.sent = null
      v.dirty = true
    }
    setUp()
    alive = ready()
    if (alive) setGone(false)
    wake()
  })

  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      for (const v of views) {
        if (v.canvas === entry.target) {
          v.visible = entry.isIntersecting
          if (v.visible) v.dirty = true
        }
      }
    }
    wake()
  })
  // Theme switches anywhere re-render every view.
  const themeChanged = () => {
    views.forEach((v) => (v.dirty = true))
    wake()
  }
  new MutationObserver(themeChanged).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
    subtree: true,
  })
  // class="dark" is only watched on <html> (a subtree class watch would fire on every re-render).
  new MutationObserver(themeChanged).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

  function resizeLayers(v: View, spec: GlassViewSpec) {
    const dpr = pixelRatio()
    const devW = Math.max(2, Math.round(spec.width * dpr))
    const devH = Math.max(2, Math.round(spec.height * dpr))
    if (devW === v.devW && devH === v.devH && dpr === v.dpr) return
    v.devW = devW
    v.devH = devH
    v.dpr = dpr
    v.canvas.width = devW
    v.canvas.height = devH
    v.bgCanvas.width = devW
    v.bgCanvas.height = devH
    v.painted = v.sent = null
  }

  // Cursor light, shared by every view. `mix` fades in on the first move and out when the
  // pointer leaves the window, so touch-only or idle pages keep the original fixed lighting.
  const pointer = { x: 0, y: 0, active: false, moved: false, mix: 0 }
  window.addEventListener(
    'pointermove',
    (e) => {
      pointer.x = e.clientX
      pointer.y = e.clientY
      pointer.active = true
      pointer.moved = true
      wake()
    },
    { passive: true },
  )
  // Scrolling moves the controls under a still cursor.
  window.addEventListener(
    'scroll',
    () => {
      pointer.moved = true
      wake()
    },
    { passive: true, capture: true },
  )
  document.documentElement.addEventListener('pointerleave', () => {
    pointer.active = false
    pointer.moved = true
    wake()
  })
  // A control answers a press by writing to the refs its `step` reads, and tells no one:
  // any press or release on the page starts the loop, which stops again if nothing moved.
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'pointerout'] as const) {
    window.addEventListener(type, wake, { passive: true, capture: true })
  }

  // Pointer light (LIGHT in engine.ts), as the kit's own engine does it: a held pointer (or
  // Space / Enter on the focused control) lights the glass where the press landed, and the light
  // stays at that point of the glass until it lets go. It follows nothing.
  const beam = { x: 0, y: 0, over: null as EventTarget | null, id: -1 }
  window.addEventListener(
    'pointermove',
    (e) => {
      if (!LIGHT.on || e.pointerId !== beam.id) return
      beam.x = e.clientX
      beam.y = e.clientY
      beam.over = e.target
    },
    { passive: true, capture: true },
  )
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!LIGHT.on || e.button !== 0 || HANDED_ON.has(e)) return
      beam.x = e.clientX
      beam.y = e.clientY
      beam.over = e.target
      beam.id = e.pointerId
    },
    { passive: true, capture: true },
  )
  const lift = (e: PointerEvent) => {
    if (e.pointerId !== beam.id) return
    beam.id = -1
    for (const v of views) v.light.press = false
  }
  window.addEventListener('pointerup', lift, { passive: true, capture: true })
  window.addEventListener('pointercancel', lift, { passive: true, capture: true })
  const key = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    const down = e.type === 'keydown'
    if (down && (!LIGHT.on || e.repeat)) return
    const focused = document.activeElement
    for (const v of views) {
      const host = v.canvas.parentElement
      const held = down && !!focused && !!host && (host.contains(focused) || focused.contains(host))
      if (held && !v.light.key && !v.light.press) v.light.x = v.light.y = 0
      v.light.key = held
    }
    wake()
  }
  window.addEventListener('keydown', key, true)
  window.addEventListener('keyup', key, true)
  window.addEventListener(
    'focusout',
    () => {
      for (const v of views) v.light.key = false
      wake()
    },
    true,
  )

  /** Works out and advances a view's pointer light. `changed`: it must be drawn again; `moving`: it still changes. */
  function pointerLight(v: View, spec: GlassViewSpec, dt: number, still: boolean) {
    const l = v.light
    const u = v.u.light
    if (!LIGHT.on && l.glow.x === 0 && u[3] === 0) return { changed: false, moving: false }
    // (Only a held pointer that has not lit this glass yet can light it: no other frame measures it.)
    if (LIGHT.on && v.lensHx > 0 && beam.id !== -1 && !l.press) {
      const rect = v.canvas.getBoundingClientRect()
      const cx = rect.left + v.lensX * spec.unit
      const cy = rect.top + v.lensY * spec.unit
      const host = v.canvas.parentElement
      const over =
        Math.abs(beam.x - cx) <= v.lensHx * spec.unit &&
        Math.abs(beam.y - cy) <= v.lensHy * spec.unit &&
        !!host &&
        beam.over instanceof Node &&
        host.contains(beam.over) &&
        !host.matches(':disabled, [data-disabled], [aria-disabled="true"]')
      if (over) {
        l.press = true
        l.x = beam.x - cx
        l.y = beam.y - cy
      }
    }
    const held = l.press || l.key
    const target = LIGHT.on && held ? LIGHT.press : 0
    let moving = false
    if (still) {
      l.glow.x = target
      l.glow.v = 0
    } else {
      moving = stepSpring(l.glow, target, held ? { omega: (2 * Math.PI) / Math.max(LIGHT.rise, 0.01), zeta: Math.min(1, Math.max(0.05, 1 - LIGHT.riseBounce)) } : { omega: (2 * Math.PI) / Math.max(LIGHT.fade, 0.01), zeta: 1 }, dt)
    }
    const shine = Math.min(1, Math.max(0, l.glow.x))
    const strength = themeOf(v.canvas) === 'dark' ? LIGHT.strengthDark : LIGHT.strength
    const span = Math.min(Math.max(LIGHT.sizeMin, LIGHT.sizeMax), Math.max(LIGHT.sizeMin, LIGHT.size * 2 * Math.max(v.lensHx, v.lensHy) * spec.unit))
    const next = shine > 0 ? [l.x / spec.unit, l.y / spec.unit, span / spec.unit, shine * Math.min(1, Math.max(0, strength))] : [0, 0, 1, 0]
    const changed = next[0] !== u[0] || next[1] !== u[1] || next[2] !== u[2] || next[3] !== u[3]
    if (changed) for (let i = 0; i < 4; i++) u[i] = next[i]
    return { changed, moving }
  }

  /** Aims the cursor light. False when it lands where it already was: nothing to draw again. */
  function aimLight(v: View, spec: GlassViewSpec) {
    const rect = v.canvas.getBoundingClientRect()
    const dx = pointer.x - (rect.left + v.lensX * spec.unit)
    const dy = pointer.y - (rect.top + v.lensY * spec.unit)
    const d = Math.hypot(dx, dy)
    // The light turns in half-degree steps (one step is less than a level of rim light on an
    // 8-bit screen): a cursor moving far from a control leaves it as it is.
    const aim = d > 0.5 ? Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) : v.aim
    const mix = spec.cursorLight ? pointer.mix : 0
    const same = mix === v.u.lightMix && (mix === 0 || aim === v.aim)
    if (aim !== v.aim) {
      v.aim = aim
      v.u.lightDir[0] = Math.cos((aim * Math.PI) / 360)
      v.u.lightDir[1] = Math.sin((aim * Math.PI) / 360)
    }
    v.u.lightMix = mix
    return !same
  }

  /** The controls this frame draws. */
  const due: View[] = []

  /** Has a view drawn with the others of this frame (`drawDue`), if there is anything new to show. */
  function present(v: View) {
    if (!alive || !v.bgTex || !ready()) return
    // The shared GL canvas only grows, and each view is drawn into the top-left corner of its
    // lowest glH rows. Sizing it to every view in turn gave it a new drawing buffer for each
    // control on each frame: the costliest call of a page with several controls.
    glH = Math.max(glH, v.devH)
    if (glCanvas.width < v.devW) glCanvas.width = v.devW
    if (glCanvas.height < glH) glCanvas.height = glH
    const u = v.u
    block.set(u.size, at.uSize)
    block[at.uUnit] = u.unit
    block[at.uDevicePx] = u.devicePx
    block[at.uBlurShift] = u.blurShift
    block.set(u.center, at.uCenter)
    block.set(u.half, at.uHalf)
    block[at.uRadius] = u.radius
    block[at.uBevel] = u.bevel
    block[at.uRefract] = u.refract
    block[at.uMag] = u.mag
    block[at.uDisp] = u.disp
    block[at.uBlurC] = u.blurC
    block[at.uBlurE] = u.blurE
    block[at.uFrost] = u.frost
    block[at.uRim] = u.rim
    block[at.uCaustic] = u.caustic
    block[at.uInner] = u.inner
    block[at.uTopRefl] = u.topRefl
    block[at.uShOp] = u.shOp
    block[at.uShSoft] = u.shSoft
    block[at.uShOff] = u.shOff
    block.set(u.stretch, at.uStretch)
    block.set(u.shift, at.uShift)
    block.set(u.frostCenter, at.uFrostCenter)
    block.set(u.frostEdge, at.uFrostEdge)
    block.set(u.surface, at.uSurface)
    block[at.uLensOn] = u.lensOn
    block.set(u.lightDir, at.uLightDir)
    block[at.uLightMix] = u.lightMix
    block.set(u.light, at.uLight)
    // Drawn from the same, its canvas has this picture already: a control that comes into view, or
    // is rendered again with everything around it, mostly has nothing new to show. (Where it stands
    // counts too: the lens's edge is smoothed over blocks of 2 x 2 px of the shared canvas.)
    const low = glH - v.devH
    const now = new Uint32Array(block.buffer)
    const last = low === v.low ? v.sent : null
    if (!v.fresh && last?.every((x, i) => x === now[i])) return
    // The rest of its canvas keeps the picture it has: only where the lens was and is can differ
    // from it, and where the backdrop has changed (one box around both, if that is less). Where
    // that comes to most of the canvas all of it is drawn: Chrome copies what a canvas shows
    // whenever only a part of it is cleared.
    const lens = reach(v)
    const all: Box = [0, 0, v.devW, v.devH]
    let parts = [all]
    if (last) {
      const moved = around(v.lens, lens)
      const both = around(moved, v.fresh ?? moved)
      const some = v.fresh && area(both) > area(moved) + area(v.fresh) ? [moved, v.fresh] : [both]
      if (some.reduce((px, part) => px + area(part), 0) < area(all) / 2) parts = some
    }
    v.sent = now.slice()
    v.low = low
    v.lens = lens
    v.fresh = null
    v.parts = parts
    due.push(v)
  }

  /**
   * Draws the controls of this frame, then copies what was drawn to their own canvases. The first
   * copy after a draw has the browser copy the whole shared canvas, and control by control every one
   * of them paid for that. So where there are several, each is drawn aside, in the place it has
   * when it is alone (its pixels depend on that place to the last bit), and its parts are put
   * on the shared canvas side by side, px for px: one copy for all of them, or for as many as it holds.
   */
  function drawDue() {
    const many = due.length > 1
    if (many && (asideW !== glCanvas.width || asideH !== glCanvas.height)) {
      asideW = glCanvas.width
      asideH = glCanvas.height
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, asideW, asideH)
    }
    const placed: { v: View; part: Box; x: number; y: number }[] = []
    const copyOut = () => {
      for (const { v, part, x, y } of placed.splice(0)) {
        const [left, top, right, bottom] = part
        const w = right - left
        const h = bottom - top
        v.ctx.clearRect(left, top, w, h)
        v.ctx.drawImage(glCanvas, x, glCanvas.height - y - h, w, h, left, top, w, h)
      }
    }
    // Where the next part goes on the shared canvas, from its bottom left, and how tall its row is.
    let x = 0
    let y = 0
    let row = 0
    for (const v of due) {
      const high = v.low + v.devH
      if (many) gl.bindFramebuffer(gl.FRAMEBUFFER, aside)
      gl.viewport(0, v.low, v.devW, v.devH)
      gl.bindTexture(gl.TEXTURE_2D, v.bgTex)
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, v.sent!)
      for (const [left, top, right, bottom] of v.parts) {
        gl.scissor(left, high - bottom, right - left, bottom - top)
        gl.drawArrays(gl.TRIANGLES, 0, 6)
      }
      if (many) gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
      for (const part of v.parts) {
        const [left, top, right, bottom] = part
        const w = right - left
        const h = bottom - top
        if (!many) {
          placed.push({ v, part, x: left, y: high - bottom })
          continue
        }
        if (x + w > glCanvas.width) {
          y += row
          x = row = 0
        }
        if (y + h > glCanvas.height) {
          copyOut()
          x = y = row = 0
        }
        gl.scissor(x, y, w, h)
        // (Every browser drops the picture it copied last on a clear, as on a draw. Not all need do so on a blit.)
        if (!placed.length) gl.clear(gl.COLOR_BUFFER_BIT)
        gl.blitFramebuffer(left, high - bottom, right, high - top, x, y, x + w, y + h, gl.COLOR_BUFFER_BIT, gl.NEAREST)
        placed.push({ v, part, x, y })
        x += w
        row = Math.max(row, h)
      }
    }
    copyOut()
    if (many) gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    due.length = 0
  }

  /** What a control from before `paint` is given for `fg`. */
  let unseen: CanvasRenderingContext2D | null = null

  function render(v: View, refresh: boolean) {
    const spec = v.spec()
    resizeLayers(v, spec)
    const theme = themeOf(v.canvas)
    const tokens = glassTokens[theme]

    let direct = true
    const bg = v.direct ? cleared(v) : v.bgCanvas.getContext('2d')!
    const lens = spec.draw(bg, (unseen ??= makeLayer().getContext('2d')!), tokens, theme, (painter, values) => {
      direct = false
      paint(v, painter, values)
    })
    v.direct = direct
    if (direct && alive) {
      v.bgTex = upload(v.bgTex, v.bgCanvas)
      v.fresh = [0, 0, v.devW, v.devH]
    }

    const u = v.u
    u.size[0] = v.devW
    u.size[1] = v.devH
    u.unit = spec.unit * v.dpr
    u.devicePx = 1 / (spec.unit * v.dpr)
    u.blurShift = Math.log2(Math.max((spec.unit * v.dpr) / SHADER_DPR_REF, 1e-3))
    u.center[0] = lens.x
    u.center[1] = lens.y
    u.half[0] = Math.max(lens.hx, 0.5)
    u.half[1] = Math.max(lens.hy, 0.5)
    u.radius = Math.max(0, Math.min(lens.radius, Math.min(lens.hx, lens.hy) - 0.5))
    u.bevel = Math.max(lens.bevel, 1)
    u.refract = lens.refract
    u.mag = lens.mag
    u.disp = lens.disp
    u.blurC = lens.blurCenter
    u.blurE = lens.blurEdge
    u.frost = lens.frost
    u.rim = lens.rim
    u.caustic = lens.caustic
    u.inner = lens.inner
    u.topRefl = lens.topRefl
    u.shOp = lens.shadowOpacity
    u.shSoft = lens.shadowSoftness
    u.shOff = lens.shadowOffset
    u.stretch[0] = lens.stretchX
    u.stretch[1] = lens.stretchY
    u.shift[0] = lens.shiftX
    u.shift[1] = 0
    setVec3(u.frostCenter, lens.frostCenter ?? tokens.frostCenter)
    setVec3(u.frostEdge, lens.frostEdge ?? tokens.frostEdge)
    // What the glass sits on (a card, the page) comes from CSS so nested glass matches it.
    if (refresh || !v.surface) v.surface = getComputedStyle(v.canvas).getPropertyValue('--glass-surface').trim() || tokens.surface
    setVec3(u.surface, v.surface.startsWith('#') ? v.surface : tokens.surface)
    u.lensOn = lens.visible === false ? 0 : 1
    v.lensX = lens.x
    v.lensY = lens.y
    v.lensHx = lens.visible === false ? 0 : lens.hx * lens.stretchX
    v.lensHy = lens.visible === false ? 0 : lens.hy * lens.stretchY
    aimLight(v, spec)
    present(v)
  }

  let last = 0
  function tick(now: number) {
    raf = 0
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    const mixTarget = pointer.active ? 1 : 0
    const mixBefore = pointer.mix
    pointer.mix = reducedMotion.matches ? mixTarget : pointer.mix + (mixTarget - pointer.mix) * Math.min(1, dt * 6)
    if (Math.abs(pointer.mix - mixTarget) < 0.002) pointer.mix = mixTarget
    const relight = pointer.moved || pointer.mix !== mixBefore
    pointer.moved = false
    let running = pointer.mix !== mixTarget
    for (const v of views) {
      const spec = v.spec()
      const moving = spec.step?.(dt, reducedMotion.matches) ?? false
      if (moving) running = true
      if (!v.visible) continue
      const lit = pointerLight(v, spec, dt, reducedMotion.matches)
      if (lit.moving) running = true
      if (moving || v.dirty) {
        const refresh = v.dirty
        v.dirty = false
        render(v, refresh)
      } else if (relight && v.devW > 0) {
        // Only the light moved: re-shade with the existing layers, no redraw or upload.
        const spec = v.spec()
        if ((spec.cursorLight && aimLight(v, spec)) || lit.changed) present(v)
      } else if (lit.changed && v.devW > 0) {
        present(v)
      }
    }
    if (due.length) drawDue()
    if (running) raf = requestAnimationFrame(tick)
    else last = 0
  }
  wake()

  return {
    async createView(canvas: HTMLCanvasElement, spec: () => GlassViewSpec, onGone: (gone: boolean) => void): Promise<GlassViewHandle> {
      const view: View = {
        canvas,
        ctx: canvas.getContext('2d', { willReadFrequently: false })!,
        spec,
        onGone,
        bgCanvas: makeLayer(),
        bgTex: null,
        painted: null,
        direct: true,
        inked: null,
        fresh: null,
        sent: null,
        low: 0,
        lens: [0, 0, 0, 0],
        parts: [],
        u: createUniforms(),
        devW: 0,
        devH: 0,
        dpr: 0,
        dirty: true,
        visible: true,
        surface: '',
        lensX: 0,
        lensY: 0,
        aim: 9999,
        lensHx: 0,
        lensHy: 0,
        light: { glow: { x: 0, v: 0 }, x: 0, y: 0, press: false, key: false },
      }
      views.add(view)
      // (A 2D canvas can lose its picture too, when the GPU is reset: it is painted and drawn again.)
      for (const c of [canvas, view.bgCanvas]) c.addEventListener('contextrestored', () => (view.painted = view.sent = null))
      if (gone) onGone(true)
      io.observe(canvas)
      resizeLayers(view, spec())
      wake()
      return {
        invalidate: () => {
          view.dirty = true
          wake()
        },
        dispose: () => {
          views.delete(view)
          io.unobserve(canvas)
          gl.deleteTexture(view.bgTex)
        },
      }
    },
  }
}

let runtime: ReturnType<typeof createRuntime> | null = null

/** Lazily creates the shared renderer (client only), for the control that asks first. */
export function getGlassRuntime(first?: GlassViewSpec) {
  runtime ??= createRuntime(first)
  return runtime
}
