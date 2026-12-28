// Liquid Glass engine — one shared WebGL2 context that draws every glass surface on the
// page and copies each result into the surface's own 2D <canvas>, so a page full of
// glass never hits the browser's WebGL context limit.
//
// Zero dependencies. A GLSL lens with tinted glass, a 1 px border, a frosted resting
// state, an opt-in gooey droplet and an opt-in frosted blur (cards). The rim mirrors what
// surrounds the glass: a colourful neighbour shows on the side that faces it.
//
// Cost model: the loop runs only while a spring moves, a surface is dirty or the
// cursor light changes; at rest it stops completely. Off-screen surfaces are not
// drawn, and neither is a frame that would come out exactly as the one on the canvas:
// nothing is asked of the GPU for it, and a frame that is drawn sends only what changed.
// `prefers-reduced-motion` freezes every spring at its target.
// If WebGL2 is missing or the context is lost, every surface falls back to plain CSS.
//
// COPY THIS FILE VERBATIM. Do not rewrite or "simplify" the shader: the look comes
// from the exact constants below. MIT — https://github.com/bilalgursen/liquid-glass

export type Rgb = [number, number, number]
export type Rgba = [number, number, number, number]

/** One frame of one glass shape. Lengths in CSS px; origin = the canvas's top-left. */
/**
 * A frosted face, in place of the kit's own light, rim and shadow (GlassLens.face; its numbers and
 * their source are in glass-surface.tsx). Lengths in CSS px.
 */
export type GlassFace = {
  dark: boolean
  /** The frost is averaged as colour^gamma: over 1 it leans to the lighter detail, under 1 to the darker. */
  gamma: number
  /** The tone of what shows through, on its luma: lift + luma × (gain − curve × luma); then its saturation. */
  lift: number
  gain: number
  curve: number
  saturation: number
  /** How deep the rim bends, and by how much at the very edge (a share of the glass's shorter half). */
  bezel: number
  pull: number
  /** The line of light on the rim, the sheen inside it, the dark hairline outside it, and how much of that is left at the top and the bottom. */
  shine: number
  sheen: number
  hairline: number
  hairlineCap: number
  /** The light on the rim comes from the pointer's side while there is one, by this much (0–1); else from straight above. */
  follow?: number
  /**
   * The light on it is the kit's own, drawn by the same code as on `liquid`,
   * and none of the face's (`hybrid` on a dark page). The number is how much its own colour would cover
   * it there (GlassLens.refraction.frost): what the rim mirrors goes by that.
   */
  kitLight?: number
  /**
   * Under 1 the face is laid over the lens's own glass, by this much, on the body and not on a blob
   * melted into it (a control whose surface is coming out of it, GlassPopup). Left out, it is the whole glass.
   */
  share?: number
  /** With `share`: how far past the body it fades out over a blob melted into it, in CSS px (default 3). */
  spread?: number
  /** Its frost, a gaussian deviation in CSS px (default: `refraction.blur`). 0: what lies behind is sharp. */
  frost?: number
  /** How far the rim parts the colours of what it bends (a share of the bend at the very edge). Left out, not at all. */
  split?: number
  /** A dark layer over what shows through, under the light (0–1). */
  dim?: number
  /** Coloured glass: its colour, and how much of it (it keeps some of the light and dark behind it). */
  tint?: { color: Rgb; alpha: number }
  /** Corners that ease into the edges (a squircle, as Apple's are) in place of circular ones. */
  squircle?: boolean
  shadow: { y: number; sigma: number; alpha: number }
}
/** A frosted face catches colour from this far round it (CSS px, with room for the softness it is read with). */
const FACE_REACH = 84
export type GlassLens = {
  /** Canvas position inside its positioned parent, and its size. */
  left: number
  top: number
  width: number
  height: number
  /**
   * Room in the canvas that is there for the glass alone, not for its shadow: this much at each
   * side and at the top (CSS px). The drop shadow fades out before the canvas's edge, so a canvas
   * that takes more room in one frame (a pull begins: the glass may stretch) would cast more of
   * it in that frame. With the room named, the shadow ends where it did without it.
   */
  room?: { x: number; top: number }
  /** CSS px per design unit (the shading is designed for a 120-unit-tall lens). */
  unit: number
  /** Body centre and half size. */
  cx: number
  cy: number
  hx: number
  hy: number
  radius: number
  /** The radius of each corner where they differ: top left, top right, bottom right, bottom left (CSS px). Omit it and all four are `radius`. */
  corners?: [number, number, number, number]
  /** Horizontal shift of the body (it pulls back while a droplet separates). */
  bodyX: number
  /** Separated droplet: centre x relative to the lens centre, radius, gooey bridge softness. */
  droplet?: { x: number; r: number; k: number }
  /**
   * More droplets, four at most, each melted into the shape before it (the body, then the
   * droplets listed earlier), so a row of them buds off as one chain (see BUD): centre relative
   * to the lens centre, radius and gooey bridge softness, in CSS px.
   */
  droplets?: { x: number; y: number; r: number; k: number }[]
  /**
   * A second rounded box melted into the body, in any direction: centre relative to the body's
   * centre, half size, corner radius and gooey bridge softness (all CSS px). Omit it and the
   * shape is exactly the body (and droplet) alone.
   */
  blob?: {
    x: number
    y: number
    hx: number
    hy: number
    r: number
    k: number
    /** Gathers the bridge around one point: the softness falls off from `x` (relative to the body's centre) over `w` px, so a thinning bridge narrows into a neck there. */
    neck?: { x: number; w: number }
    /** Fades the softness out towards the body's far edge: `amount` 0–1 (0 = none), recovering over `reach` × the body's height from that edge. */
    fade?: { amount: number; reach: number }
    /**
     * The blob's own glass, when it is not the body's: tint cover (0–1), frost in CSS px, the
     * bend's falloff and depth (as `tune.bendCurve` / `tune.bendDepth`) and a rim line
     * (opacity, width in CSS px). It casts no shadow then, and the two glasses melt at the neck.
     * `color` is its tint colour (left out: the body's `color`), `saturation` how vivid what
     * shows through it is (left out: the lens's own) and `borderShade` the line's grey, from
     * 0 black to 1 white (left out: white).
     */
    material?: { frost: number; blur: number; bendCurve: number; bendDepth: number; borderAlpha?: number; borderWidth?: number; color?: Rgb; saturation?: number; borderShade?: number }
  }
  /** Bevel width (design units). */
  bevel: number
  /**
   * Width of the band that bends the backdrop (design units), when it must not follow
   * the bevel: a lens with square corners keeps its bevel within the corner radius but
   * still bends as deep as a pill. Omit for the default, `bevel × 0.35`.
   */
  band?: number
  shadow: number
  shadowSoftness: number
  shadowOffset: number
  /** `true`: the drop shadow begins right at the glass's edge. Left out, it comes up a little way off the edge, as the kit's buttons cast it. */
  shadowFlush?: boolean
  /** The glass has a frosted face (see GlassFace): how it bends, is lit and casts a shadow is then that face's. With `refraction.tab`, the lens is lit to go with such a bar. */
  face?: GlassFace
  /**
   * Glass with a look of its own in the frame of a frosted Card: the light on its rim, the dark line
   * outside it and its corners (frameOf in glass-surface.tsx). On a blob with a glass of its own it
   * is the blob's; on the body it is `body` of it (0–1).
   */
  frame?: { shine: number; sheen: number; hairline: number; hairlineCap: number; body: number }
  /** 0 = flat liquid (no light or shadow), 1 = full glass lighting. */
  strength: number
  color: Rgb
  surface: Rgb
  /** How much the rim thins towards the surface colour (tinted glass). */
  edgeClear: number
  border?: Rgb
  /** Opacity of the border line (0–1, default 1). */
  borderAlpha?: number
  /** Width of the border line in CSS px (default 1). */
  borderWidth?: number
  /** An outline: a second flat line on the very edge of the glass, `width` CSS px wide. The border line, if any, then lies just inside it. */
  outline?: { color: Rgb; alpha: number; width: number }
  /** Textured lens: paints what lies beneath and bends it. */
  refraction?: {
    /**
     * Return `false` when both layers came out exactly as the last time, colours included: they
     * are not uploaded again, not even on a frame that re-read sizes and colours. Return `'same'`
     * when they were painted anew and came out so: they are not uploaded either, and the painter
     * is next asked when it would be after any new picture (REPAINT_EVERY). `kept`: the
     * engine still has what this painter last painted, at this size. Then `false` may be said
     * without painting at all, and `'back'` says that only `back` was painted, and the `front` of
     * last time goes on. A painter that declares only `back` has no front layer (none is cleared
     * or uploaded).
     */
    paint: (back: CanvasRenderingContext2D, front: CanvasRenderingContext2D, kept?: boolean) => void | boolean | 'back' | 'same'
    /** `false`: a painter that asks for `kept` has no front layer either. */
    front?: false
    refract: number
    magnify: number
    dispersion: number
    blurCenter: number
    blurEdge: number
    /** 1 = frosted (flat `color`), 0 = perfectly clear. */
    frost: number
    /** Frosted blur of the backdrop: a gaussian deviation in CSS px, like CSS `blur()`. 0 or omitted = sharp. */
    blur?: number
    /** How much of the frost shows over the sharp bend (0–1, default 1). */
    blurMix?: number
    /**
     * Radial bend, as the old SVG card drew it: each point near the rim looks towards the
     * centre, by this fraction of the viewport (0.065 there), falling off as (1 − d/half)^bendCurve,
     * and the frost blurs the bent picture. `refract`, `magnify` and the bend band are then unused.
     */
    radial?: number
    /**
     * Bezel bend, as Glisse's glass bends a picture (github.com/0kzh/glisse, MIT): a point a share
     * x of the bevel's width in from the edge shows what lies `bend × (1 − √((2 − x) x))` further
     * in, along the way in from the rim. `depth` is the bevel's width and `bend` the pull at the
     * very edge, both in CSS px (a bevel as wide as half the glass is a dome: a lens; a negative
     * bend pulls outwards). `zoom` magnifies about the centre (1 = not at all). `split` is how far
     * apart the colours are read along the bend, as a share of it (Glisse: 0.2 × its dispersion).
     * `shine` is the light on the rim, 0–1: a white line 1.2px wide, lit from the upper left and,
     * as its echo, the lower right. `refract`, `magnify`, `radial` and the bend band are then unused.
     */
    bezel?: { depth: number; bend: number; zoom?: number; split?: number; shine?: number }
    /**
     * The lifted lens of a tab bar (GlassTabBar), a capsule that bends its picture its own way
     * (tabLens in the shader): `back` is the page with the bar on it, bent round the lens and not
     * magnified; `front` the labels alone, magnified by `zoom` and curled in at the rim. `lift` is
     * how far it is up (0–1), `size` how much of its size it has. The bend is measured for a lens
     * 78px tall: `px` is how many CSS px one of its px takes on another (default 1). The other bends are then unused;
     * the light, the rim and the shadow are the lens's as on any glass.
     */
    tab?: { lift: number; size: number; zoom: number; dark: boolean; px?: number }
    /**
     * Glass that travels over a page changing under it (a slide's thumb over its track): the
     * painter paints all of it on every frame, and the glass reads only what lies under its body,
     * bent `refract` at most, and as far again as its blur gathers. Only that part of the
     * picture is uploaded; the rest of the texture keeps what it last held, which the glass never
     * reads (and once it would, the whole picture is painted again). Glass whose reading that does
     * not bound (a bezel, a radial bend, a frost, a blob or droplets, glass melted into another)
     * uploads its whole picture as before.
     */
    part?: boolean
  }
  /**
   * What the rim mirrors, while the glass is clear: the page around it (see MIRROR). `paint` draws it into a context
   * whose origin is the canvas's top-left (one unit = one CSS px), `reach` CSS px past the canvas
   * on every side; leave the glass itself out. `height` is the glass's own height at rest, in CSS
   * px: the rim looks about that far. A neighbour brighter or more colourful than the surface
   * shows on the rim that faces it, and the rim light's far side takes its colour. Without it the
   * glass mirrors the surface colour alone, which shows nothing. The picture is small and taken
   * rarely: when sizes and colours are re-read and when the canvas changes size, a few times a
   * second at most. `live` takes it again while the glass moves, too. A picture that shows
   * something new does not replace the last one at once: the rim goes over to it (MIRROR.fade).
   */
  reflection?: { paint: (around: CanvasRenderingContext2D, reach: number) => void; height: number; live?: boolean }
  /** Fine-tuning of the look. Every field defaults to the kit's own value, noted in brackets. */
  tune?: {
    /** × rim light [1] and × its line's thickness [1]. */
    rim?: number
    rimWidth?: number
    /** × fresnel glow on the lit side [1], × inner shading [1], × top reflection [1], × warm caustic [1]. */
    fresnel?: number
    inner?: number
    reflection?: number
    caustic?: number
    /** × what the rim of clear glass mirrors of its surroundings [1] (see `reflection` above; 0 = nothing). */
    mirror?: number
    /** Falloff of the bend from the rim inwards, an exponent [1.6]; × how far in it reaches [1]. */
    bendCurve?: number
    bendDepth?: number
    /** Saturation of what shows through [1]; × the frost at the rim [1]. */
    saturation?: number
    frostEdge?: number
  }
  /** Rim light leans towards the cursor. */
  cursorLight: boolean
  /**
   * Light let into the glass at one point (a press): centre relative to the body's centre and
   * reach, in CSS px, and how strong (0 = none; see GLOW). It brightens all the glass near it alike, a melted blob
   * included, unless `blob` says how much of it the blob takes (0–1; 0 keeps the light to the body). `halo` lets it
   * spill past one edge, the body's or the blob's (0–1, how much): there
   * it brightens the page's colour the same way. Without it nothing shows outside the glass.
   */
  glow?: { x: number; y: number; r: number; amount: number; blob?: number; halo?: { around: 'body' | 'blob'; amount: number } }
  /** `false`: this glass does not take the light under the pointer (see LIGHT). Every other glass does, unless that light is turned off. */
  pointerLight?: boolean
  /**
   * Another view this glass continues (one shape drawn by two canvases, each on its side of a
   * seam): it takes that view's light of a press (LIGHT) as it is, where it is on screen, instead
   * of one of its own, so the light does not stop at the seam.
   */
  lightOf?: GlassView
  /**
   * The parts of this canvas that show at all, where its owner cuts it with a CSS `clip-path` (one
   * shape drawn by two canvases, each on its side of a seam): boxes in the canvas's own CSS px, none
   * over another, a little larger than the cut. The rest is not asked of the GPU, and stays empty.
   */
  shows?: { x: number; y: number; w: number; h: number }[]
  /** Lens centre on screen, for aiming the cursor light. */
  screenX: number
  screenY: number
  /**
   * How large one CSS px of the canvas is on screen: the host's own CSS `scale` and its
   * ancestors' (1 when omitted). Glass that melts into its neighbours (COHESION) is measured with it.
   */
  scale?: number
}

export type GlassView = {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  dirty: boolean
  /**
   * Set it (and wake the engine) when what lies behind the glass may have changed and the glass
   * itself has not, as on scroll: the layers are painted again, sizes and colours are not re-read.
   */
  repaint?: boolean
  /**
   * What surrounds the glass, when it changes and neither the glass nor what lies behind it
   * does, as a box that scrolls beside it. `'moving'` while it changes: the picture the rim
   * mirrors (see `reflection`) is not taken until it rests, whoever asks for it. `'changed'` (and
   * wake the engine) once it has come to rest: that picture is taken again, and nothing else is
   * read. The glasses told so on one frame go over to their new pictures together, a frame apart.
   * The engine sets both itself for a box that scrolls beside glass that mirrors (AROUND_REST);
   * whoever changes the surroundings some other way sets `'changed'`.
   */
  around?: 'moving' | 'changed'
  visible: boolean
  /** Advance springs; return true while anything still moves. */
  step: (dt: number, reducedMotion: boolean) => boolean
  /** The shape to draw, or null to clear. `refresh`: re-read sizes and colours. */
  lens: (refresh: boolean) => GlassLens | null
  /** A frame has been drawn. It is on the canvas once the engine's frame has ended, or as soon as `settled` asks for it. */
  drawn?: () => void
  /** The GPU context is gone: return to the plain CSS look. */
  lost: () => void
  /**
   * `true`: a pointer that holds this glass pulls it after itself (see PULL). Buttons ask for it;
   * no other glass is pulled. A view may change it at any time: set back to `false`, held glass is let go.
   */
  pull?: boolean
  /** Set by the engine: a pointer holds this glass and may be pulling it. The press lasts as long, outside the glass too. */
  held?: boolean
  /**
   * The CSS scale this view wants on its host (1 = none), when it swells its host itself. The
   * engine writes the host's `scale`: this, times the stretch of a pull. A view that sets it
   * never writes `host.style.scale` itself.
   */
  grow?: number
  /**
   * `true`: this glass is a button (see "The light of a press", above GLOW). A press on it lets
   * light in where it lands (GLOW), on top of the light every glass takes under a press (LIGHT).
   * Left out, the glass is a surface (a card, a menu, a lens) and takes LIGHT alone. The engine
   * hears the press and the keys itself: a view only says what it is.
   */
  button?: boolean
  /** A surface that takes a button's light under a press (GLOW), this much of it (0–1), and is no button otherwise: it does not melt into its neighbours (GlassTabBar's bar). */
  flash?: number
  /** With `button` or `flash`: the element a press must land in, when it is not the glass's host. */
  pressArea?: Element
  /**
   * `false`: this surface does not take the engine's light around a choice pressed in it (see the
   * rule above GLOW), because it brings that light itself (GlassPopup's lists do) or wants none.
   */
  choices?: boolean
  /**
   * Set by the engine: where a pull has this glass (px from its rest) and how it stretches its
   * host (1 = not at all), as written on the host this frame. A view reads it to undo the stretch
   * on its canvas and draw it in the glass instead (GlassLayer and GlassPopup do).
   */
  pulled?: { x: number; y: number; sx: number; sy: number }
  /**
   * Set by the engine: the hosts of the glass this one melts into (COHESION), or none. Melted,
   * they are one body with it, so a view leaves them out of its picture of what lies behind
   * (GlassLayer does). The list is replaced only when the glass it names changes.
   */
  near?: Element[]
  /**
   * `true`: this glass follows its host by measuring it in `lens`, on every frame (GlassPopup's
   * control does). So it is asked for it on every frame a finger moves, too, whatever that drags
   * along; other glass rides with the page and is spared.
   */
  follows?: boolean
  /**
   * The parts of the shader its first frame needs (GlassPart; none of them: `[]`), as far as its
   * owner can tell. The engine starts on that program as the view comes in, and glass that comes
   * with the page is first drawn once it is ready: nothing waits for it, and until then it has its
   * plain CSS look. Left out, or wrong, it costs time and nothing else.
   */
  parts?: readonly GlassPart[]
}

/**
 * The parts of the shader that only some glass needs (PARTS in the engine): a `face` (GlassLens.face),
 * the `tab` bar's lens (refraction.tab), a Card's `frame`, a radial or bezel `bend`, the frost worked
 * out beforehand on large glass (`pass`), `drops` (droplet and droplets), a `blob`, what melts into a
 * `near` button, and `lit`: a face with the kit's own light over it (`hybrid` on a dark page), or one
 * that gives way to the lens's own glass (`share`). Glass without a face always has that light.
 */
export type GlassPart = 'face' | 'tab' | 'frame' | 'bend' | 'pass' | 'drops' | 'blob' | 'near' | 'lit'

export type GlassEngine = {
  add: (view: GlassView) => void
  remove: (view: GlassView) => void
  /**
   * Glass that needs these parts of the shader is coming (GlassPart; left out: a lens with a
   * `face` or `refraction.tab`): its program is made ready ahead of the first frame that needs it.
   * `later`: that glass is not on the page yet (a surface that opens, a droplet that comes out), and
   * its program waits until the glass that is has been drawn. Nothing depends on it but time: a frame
   * whose program was never asked for waits for it. (What a view needs from the start is its `parts`.)
   */
  prepare: (parts?: readonly GlassPart[], later?: boolean) => void
  /** Schedule a frame (call after changing state the springs read). */
  wake: () => void
  /**
   * Hands the engine a motion that resizes or moves glass from outside it (a spring on a host's
   * height, written to the DOM). `step` is called at the start of every frame, before any glass
   * is measured or drawn, with the seconds since the last one, and says whether it still moves:
   * the glass is then drawn as its host is on that same frame. A loop of its own beside the
   * engine's runs after the glass has drawn, and the glass shows the frame before. A motion
   * that rests is let go of; the function returned lets go of it sooner.
   */
  drive: (step: (dt: number) => boolean) => () => void
  /**
   * Lights a glass at its centre with no press behind it, for one that answers what has ended by
   * itself (see the rule above GLOW). A button takes the light of a press (GLOW: it comes up,
   * holds a moment and fades as it spreads): GlassLayer calls it with the swell of a `pulse`. A
   * surface takes the soft light of a choice made in it (GLOW's `select` values). `on`: the
   * element the light is measured on when it is not the canvas's parent (a thumb in its track);
   * `press: true` gives a surface the button's light, spilling past its edge as an open
   * surface's does (a thumb that has ended a slide: white glass shows a light only around itself).
   * `brief: true` times it by GLOW_BRIEF: it peaks at once and fades fast.
   */
  light: (view: GlassView, how?: { on?: HTMLElement; press?: boolean; brief?: boolean }) => void
  /**
   * Whether a light is still on this glass (a press's, or one `light` gave it). Glass that is only
   * drawn while it moves (a lens that has landed) stays until this is false: taken away sooner,
   * what is left of the light would go out in one frame.
   */
  lit: (view: GlassView) => boolean
  /** Whether this host's glass came with the page and still waits for its first drawing: it has its plain CSS look until then. */
  awaits: (host: Element) => boolean
  /** Any CSS colour (oklch, var(), color-mix…) → 0..1 RGBA. */
  resolveColor: (css: string) => Rgba
}

/** Damped spring. `omega` = speed (rad/s), `zeta` = damping ratio (< 1 bounces). Returns true while moving. */
export type Spring = { x: number; v: number }
export function stepSpring(s: Spring, target: number, { omega, zeta }: { omega: number; zeta: number }, dt: number) {
  const d = s.x - target
  if (zeta > 0.9995) {
    const b = s.v + omega * d
    const e = Math.exp(-omega * dt)
    s.x = target + (d + b * dt) * e
    s.v = (s.v - omega * b * dt) * e
  } else {
    const wd = omega * Math.sqrt(1 - zeta * zeta)
    const b = (s.v + zeta * omega * d) / wd
    const e = Math.exp(-zeta * omega * dt)
    const cos = Math.cos(wd * dt)
    const sin = Math.sin(wd * dt)
    const x = (d * cos + b * sin) * e
    s.x = target + x
    s.v = e * wd * (b * cos - d * sin) - zeta * omega * x
  }
  // Thresholds scale with the target so pixel springs do not idle on an invisible tail.
  const scale = Math.max(1, Math.abs(target))
  const settled = Math.abs(s.x - target) < 5e-4 * scale && Math.abs(s.v) < 0.005 * scale
  if (settled) {
    s.x = target
    s.v = 0
  }
  return !settled
}

/**
 * The light of a press. The rule, kept here and applied by the engine:
 *
 * - A button is lit by GLOW: a press lets light in where it lands, the light holds a moment and
 *   fades as it spreads. A view says `button: true` and the engine does the rest (Button, Action
 *   Button and Button Group, through GlassLayer). The control of a surface that opens (GlassPopup)
 *   is a button too and brings the same light itself (`glow` on its lens), because there it goes
 *   on to open the surface.
 * - A surface is lit by LIGHT alone: a soft white light where the press lands, for as long as it
 *   is held. Every glass that is not a button is a surface: a card, a menu or a list that has
 *   opened, a lens, a thumb, a badge. Nothing asks for it; `pointerLight: false` on a lens opts out.
 * - A surface that holds choices also lights up around a choice pressed in it, with GLOW's
 *   `select` values: a wide, soft light that stays inside the glass. A choice is an option, a
 *   menu item, or anything marked `data-glass-item` or `data-glass-pick`. The engine does it for
 *   every surface (a menu, a submenu, a card with rows); the lists of a Select, a Dropdown Menu
 *   and a Popover bring the same light themselves (theirs leaves with the surface) and say
 *   `choices: false`.
 * - A surface pressed as one control takes a share of a button's GLOW too, and says how much (`flash`): the bar of
 *   a GlassTabBar, whose tabs have no glass of their own.
 * - A button takes LIGHT too, beneath its GLOW. No light follows the pointer, and a pointer that
 *   only rests on the glass lights nothing.
 * - A button that swells by itself at the end of something (GlassLayer's `pulse`: an action that
 *   has succeeded) takes the same GLOW at its centre, as if pressed there once: the swell is a
 *   press nobody made, and it is lit as one. So is the thumb of a slide that has ended in a
 *   success. A surface that lands by itself (a lens arriving on an option, an accordion's item
 *   that opens) takes the soft light of a choice at its centre. The engine does all of it
 *   (`light`); a component says when it has landed, and never draws the light.
 *
 * A new component follows the rule by saying what it is: it never draws a light of its own.
 *
 * GLOW: a press lets light into the glass where it lands. The light paints nothing: it brightens what
 * is already there, keeping its colour (luminance L becomes L^(1 / (1 + amount)) at the centre,
 * so black stays black and white stays white). These are
 * the values for wider controls; GLOW_SMALL, below, holds the same set for small ones.
 */
export const GLOW = {
  /** One press, at the centre of the light. Presses that land before the last has faded add up, to `stack` presses at most. */
  amount: 3.55,
  stack: 3,
  /**
   * A choice made inside an open surface: this much of a press, and a light of its own size. It
   * is a wide, soft light around the choice (`selectReach` at first, `selectSpread` more as it
   * fades, both × the control's height) and it leaves as the surface starts back in.
   */
  select: 0.45,
  selectReach: 1.6,
  selectSpread: 1.2,
  /** A choice's light is gone once the surface is this far back in (0–1 of the way open; higher = it leaves sooner). */
  selectLeave: 0.5,
  /** The light's reach at first, and how much further it spreads as it fades (both × the control's height). */
  reach: 1.65,
  spread: 3,
  /** It stays for at least this long (seconds), comes up at `riseSpeed`, fades at `fadeSpeed` and spreads at `spreadSpeed` (springs: higher = faster). */
  hold: 0.2,
  riseSpeed: 60,
  fadeSpeed: 5.5,
  spreadSpeed: 5,
  /**
   * The press that opens a surface: its light grows with the surface until it covers it whole
   * (its reach ends at `cover` × the surface's diagonal). It lets go once the surface is this
   * far open (0–1) and fades at `coverFadeSpeed`: a flash, not a wash.
   */
  cover: 0.9,
  coverUntil: 0.1,
  coverFadeSpeed: 10,
  /** How much of the light spills past an open surface's edge (0 = none). */
  halo: 0.35,
}
/**
 * What the rim mirrors of the page around the glass. Each point of the rim looks outwards and
 * takes the colour of what it faces, where that differs from the surface the glass sits on: an
 * orange button above a control shows as an orange edge along its top. Only clear glass
 * mirrors: glass in its own colour (tinted, or a lens frosted over at rest) shows nothing.
 * These values are the look.
 */
export const MIRROR = {
  /**
   * How much of a neighbour shows on the rim's line (1 at most: the line is the rim light's own,
   * as thin as the one that leans towards the cursor), and in the band that begins inside it.
   */
  line: 1,
  band: 0.7,
  /**
   * How deep that band goes: this × the glass's shorter half (or its reach, on taller glass).
   * The rim's edge looks `reach` far; the look shortens with depth and ends here, so a
   * neighbour's picture fills the band where it is near and thins out where the rim turns
   * away from it: a crescent on a round glass.
   */
  depth: 0.58,
  /** How fast the picture fades from the rim inwards, an exponent (1 = evenly, higher = it keeps closer to the rim). */
  fall: 1,
  /** How soft the picture is: the patch each point gathers, × the reach (0 = a sharp mirror). */
  soft: 1,
  /** How much more than its plain difference from the surface a neighbour counts. */
  gain: 1.8,
  /** How much a darker neighbour dims the rim (× the above; 0 = not at all). */
  dim: 0.65,
  /**
   * Glass that lies on a picture (a photo, a coloured block) mirrors what differs from that
   * picture, not from the page: what is under it shows through and is no neighbour, so the tint
   * covers the glass to its edge. The picture counts from this much difference from the page's
   * surface (0–1; below it, it is a neighbour's colour reaching in), and in full from `underFull`.
   */
  under: 0.08,
  underFull: 0.24,
  /** How far the rim's edge looks: this × the glass's height, between `reachMin` and `reachMax` px. */
  reach: 0.55,
  reachMin: 24,
  reachMax: 96,
  /** What a point gathers along its look: shares from its near part, from further out and from its far end. */
  near: 0.25,
  mid: 0.35,
  far: 0.4,
  /** The rim light's far side: its brightness (× the lit side's), and how much of the surroundings' colour it takes (0 = always white). */
  bounce: 0.6,
  tint: 1,
  /**
   * A new picture of the surroundings does not take the old one's place at once: the rim goes
   * over to it in this long (ms), slowly out of the old colours and slowly into the new ones, as
   * a breath (0 = at once). The two pictures are mixed into the one the glass reads, a few
   * thousand texels: the glass itself reads no more than before. A picture that shows what the
   * last one showed starts nothing.
   */
  fade: 600,
}

/**
 * The same light on a small control: a single icon, or a label of about five letters (up to
 * roughly twice as wide as it is tall, as in GOOEY). In between the two sets are blended. The
 * light stays close to the press there, comes up slower and holds until the surface is half open.
 */
export const GLOW_SMALL: typeof GLOW = { ...GLOW, reach: 0.7, spread: 0.7, riseSpeed: 24, coverUntil: 0.5 }

/**
 * The light of a glass lit once by itself and briefly (`light(view, { brief: true })`): the Tabs
 * lens as it lands, a Slide to Confirm thumb that has ended in success. It peaks at once, holds
 * barely and fades fast; these replace GLOW's timing for that one light, whatever the glass's size.
 */
export const GLOW_BRIEF = { hold: 0.05, riseSpeed: 90, fadeSpeed: 11, spreadSpeed: 10 }

/** The light on a morphing control (Popover): GLOW's, staying longer and adding up a little further. */
export const MORPH_GLOW: typeof GLOW = { ...GLOW, stack: 3.5, hold: 0.5 }
export const MORPH_GLOW_SMALL: typeof GLOW = { ...GLOW_SMALL, stack: MORPH_GLOW.stack, hold: MORPH_GLOW.hold }

/**
 * LIGHT, the light every glass takes under a press and the only one a surface takes (the rule is
 * above GLOW): glass lit from within, beginning where the press landed. A press (any
 * pointer, or Space / Enter on the focused control) brings it up, and it stays at that point of
 * the glass for as long as the press is held, wherever the pointer goes; let go, it sinks back.
 * It follows nothing, and a pointer that only rests on the glass lights nothing. It is white laid over the
 * glass: strongest at that point, falling off evenly to nothing at its radius, and it never
 * leaves the glass. Every glass takes it: the kit's controls, and a surface that opens
 * (GlassPopup), on top of its own light (GLOW). A lens that says `pointerLight: false` does not,
 * and `on: false` turns it off everywhere. The light and its numbers are those of Glass HQ's liquid-glass 0.0.2 (MIT,
 * https://github.com/Glass-HQ/liquid-glass). Read on every frame: do not tune them casually.
 */
export const LIGHT = {
  on: true,
  /** How white the glass is under the pointer at full light (0–1): on a light page, and on a dark one. */
  strength: 0.3,
  strengthDark: 0.16,
  /** How much of the full light a press brings. */
  press: 1,
  /** The light's radius: `size ×` the glass's longer side, between `sizeMin` and `sizeMax` px. */
  size: 0.9,
  sizeMin: 36,
  sizeMax: 180,
  /** A press comes up in about `rise` seconds, overshooting a little (`riseBounce`: 0 = none), and sinks back in `fade` seconds, without bounce. */
  rise: 0.24,
  riseBounce: 0.2,
  fade: 0.42,
}

/** Every spring the kit uses. Hover width/height bounce out of phase: the glass wobbles like a drop. */
export const SPRINGS = {
  press: { omega: 16, zeta: 0.6 },
  hoverX: { omega: 17, zeta: 0.42 },
  hoverY: { omega: 12, zeta: 0.34 },
  /** A droplet separating from the body: slow, one small overshoot. */
  dropletOut: { omega: 5, zeta: 0.72 },
  /** The droplet melting back in (pointer leaves or presses). */
  dropletIn: { omega: 13, zeta: 0.7 },
  /** A row of droplets budding off (BUD): the body pulling back, a droplet on its way out, and all of it going back in. */
  budBody: { omega: 9, zeta: 0.6 },
  budOut: { omega: 10.8, zeta: 0.75 },
  budIn: { omega: 31.46, zeta: 1 },
  /** A lens sliding to the newly selected option. */
  slide: { omega: 14, zeta: 0.75 },
  /** A dragged lens following the finger. */
  drag: { omega: 40, zeta: 0.999 },
} as const

/**
 * Glass that a held pointer pulls after itself: press it, drag away, and it follows a little way
 * through a rubber band, stretches along the pull and thins across it, then swings back like gel
 * when let go. It is for buttons: the engine does it for glass whose view says `pull: true`
 * (GlassLayer does, so Button, Action Button and Button Group; `pull={false}` there keeps one in
 * its place), the innermost one under the press, by moving and stretching its host (CSS
 * `translate` and `scale`, content included). The control of a surface that opens (GlassPopup:
 * Select, Dropdown Menu, Popover, Menu) is a button too while it is shut, and opens when the press
 * is let go on it. No other glass is pulled, and `on: false` here turns it off everywhere. The motion and its numbers are those of Glass HQ's liquid-glass 0.0.2 (MIT,
 * https://github.com/Glass-HQ/liquid-glass). Read on every frame: do not tune them casually.
 */
export const PULL = {
  on: true,
  /**
   * Glass whose longer side is at most this (px) is small: it follows the pointer from the point
   * it was pressed at. Larger glass moves only once the pointer is past its edge, by how far past.
   */
  smallUntil: 72,
  /** The furthest the pull moves small glass, px: `smallReach + smallReachPerPx × its longer side`. */
  smallReach: 4,
  smallReachPerPx: 0.15,
  /** The same for larger glass, `reachMax` at most. */
  reach: 3,
  reachPerPx: 0.04,
  reachMax: 10,
  /** How fast the band stiffens: 0.55 is a scroll view's. */
  resistance: 0.55,
  /** Following the pointer takes `follow + followPerPx × the longer side` seconds, without bounce (larger glass is heavier). */
  follow: 0.18,
  followPerPx: 5e-4,
  /** Let go: back to rest in about `release` seconds, overshooting like gel (`releaseBounce`: 0 = none, towards 1 = more). */
  release: 0.5,
  releaseBounce: 0.42,
  /**
   * The stretch along one axis: `stretch × the pull ÷ the glass's size that way`, plus
   * `stretchPerSpeed ×` the pull's own speed and `stretchPerDrift ×` the speed the glass's place
   * on the page moves at (px/s). Small glass stretches by `smallStretchMax` at most, larger by
   * `stretchMax`. Across, the glass thins by the square root of the stretch.
   */
  stretch: 0.5,
  stretchPerSpeed: 7e-5,
  stretchPerDrift: 5e-5,
  smallStretchMax: 0.2,
  stretchMax: 0.12,
  /** The drift speed is smoothed in at this rate while held, and dies out at `driftOut` (per second). */
  driftIn: 12,
  driftOut: 10,
}

/**
 * Cohesion: the glass of two buttons that come near each other melts into one body, as two drops
 * of liquid do. Within reach the sides that face each other lean out, nearer still a bridge forms
 * between them, and it thins and lets go as they part, whatever brings them together: a pull, a
 * swell, the layout. It is for buttons: the engine does it for glass whose view says
 * `button: true` (GlassLayer's, so Button, Action Button and Button Group). A surface (a card, a
 * menu, a lens) never melts, and a button never melts into glass it sits inside. Each canvas
 * draws its own side of the bridge, up to the line where the two glasses are as near, and across
 * the bridge they share their looks (bevel, bend, tint, shadow), so the line does not show (one
 * over the other, each casts its own shadow whole instead: the upper one's falls across the line). Joined,
 * the light of a press on one runs on into the other (`light` says how much of it), as far as it
 * reaches (GLOW and LIGHT, measured from where the press landed). The shape is a smooth union of
 * the glasses' distance fields, the fusion of Liquid Glass Studio (MIT,
 * https://github.com/iyinchao/liquid-glass-studio). `on: false` turns it off everywhere. Read on
 * every frame: do not tune them casually.
 */
export const COHESION = {
  on: true,
  /**
   * How soft the bridge is: `reach ×` the shorter glass's height, between `reachMin` and
   * `reachMax` px. Two glasses begin to melt once the gap between them is under this (it eases in
   * until the gap is half of it), and join into one once the gap is under half of it.
   */
  reach: 1.2,
  reachMin: 2,
  reachMax: 6,
  /**
   * How much of the light of a press on one glass runs on into a glass it has melted into, once
   * the bridge between them has some body (0 = none: each keeps its own light; 1 = all of it, as
   * one body). Short of that, the light crosses only where the two meet.
   */
  light: 0.07,
  /** That light fades as it goes into the other glass, as a reflection would: it is down to a third this far from where the two meet (× that glass's half height). */
  lightFade: 1,
}

/** The bridge's softness between glass of this height (px) and glass as tall or taller (COHESION); 0 while it is off. */
export function cohesionSoftness(height: number) {
  if (!COHESION.on) return 0
  return Math.min(Math.max(COHESION.reach * height, COHESION.reachMin), Math.max(COHESION.reachMin, COHESION.reachMax))
}

/**
 * Budding: a row of droplets let out of a body's end as one chain (GlassLayer with more than one
 * `data-glass-drop`; GlassSearch's layers). The body pulls back, and its end leaves the first
 * droplet behind where that one belongs: it swells there and pinches off. The others come out
 * of the first one's far side as one small string, and grow as they spread to their places,
 * letting go of each other on the way. Going back in is one quick motion (SPRINGS.budIn). Each
 * droplet's own element rides with it (GlassLayer writes where it is and how far out). These
 * values are the look: do not tune them casually.
 */
export const BUD = {
  /**
   * The body has pulled back for this long (seconds) before the first droplet shows. The others
   * follow it together, `lead` later, each of them `stagger` after the one before: the first is
   * out and free of the body while the rest are still a small cluster at its end.
   */
  wait: 0.117,
  lead: 0.05,
  stagger: 0.02,
  /** Where the others start from: this share of the way from the first droplet's place to their own (0 = all out of the first, 1 = each in its place). */
  from: 0.5,
  /** A droplet's size as it comes out (× its own). It is full size this far along its way (0–1), each one after the first that much later. */
  seed: 0.35,
  grown: 0.55,
  grownStep: 0.05,
  /** The furthest a droplet swings past its place (× its way there). The canvas keeps room for it. */
  overshoot: 0.06,
  /** The bridge between a droplet and what it buds from: its softness at most, × the glass's height at rest. */
  softness: 0.26,
}

/**
 * Presses the kit sends itself: GlassPopup keeps a press that would open its surface and hands it
 * on when it is let go. Such a press is no pointer holding the glass: nothing is pulled or lit by
 * it, and no release follows it. Whoever dispatches one adds it here first.
 */
export const HANDED_ON = new WeakSet<Event>()

/**
 * The kit's two tempos. `default`: every motion at the time it was made with. `quick`: the same
 * motions in less time, after Emil Kowalski's rules for interface motion: a list or a menu that opens
 * is in place within 2% by 250 ms and gone by 200 (closing a little faster than opening), a
 * disclosure by 300, a label that changes by 250. Only the time changes, never the shape. The page's tempo is `setGlassTempo`'s
 * (it also marks <html data-glass-tempo>); a component's `tempo` prop overrides it for that one.
 */
export type GlassTempo = 'default' | 'quick'
/** What `quick` plays the motions at. Popups: × their pace. Menu: its spring times (seconds). */
export const QUICK = {
  /** The stretch (Select, Dropdown Menu): 2.12 × as fast opening (in place by 250 ms), 1.12 × closing (gone by 200 ms). */
  stretch: { open: 2.12, close: 1.12 },
  /** The morph (Popover, Dropdown Menu `over`): the way down included, in place by 250 ms; back in by 200 ms. */
  morph: { open: 3.4, close: 2.08 },
  /** The growing menu (Menu): MENU.open and MENU.close in place of Glass HQ's 0.42 and 0.32. */
  menu: { open: 0.4, close: 0.27 },
}
let tempoNow: GlassTempo = 'default'
const tempoListeners = new Set<() => void>()
/** The page's tempo. */
export const glassTempo = () => tempoNow
/** Sets the page's tempo, for every component that has no `tempo` of its own. */
export function setGlassTempo(tempo: GlassTempo) {
  tempoNow = tempo
  if (typeof document !== 'undefined') {
    if (tempo === 'quick') document.documentElement.dataset.glassTempo = 'quick'
    else delete document.documentElement.dataset.glassTempo
  }
  tempoListeners.forEach((l) => l())
}
/** Told whenever the page's tempo changes (for React: useGlassTempo in glass-layer.tsx). */
export function onGlassTempo(listener: () => void) {
  tempoListeners.add(listener)
  return () => void tempoListeners.delete(listener)
}
/** A component's tempo: its own `tempo` prop, else the page's. */
export const tempoOf = (own?: GlassTempo) => own ?? tempoNow
/**
 * The CSS times `quick` changes, as custom properties: a label or an icon that changes (GlassSwap,
 * Action Button's letters, a popup control's label). The nearest `data-glass-tempo` decides, so a
 * component's own `tempo` wins over the page's.
 */
export const TEMPO_CSS = `[data-glass-tempo=quick]{--glass-swap-time:.25s;--glass-swap-ease:cubic-bezier(0.23,1,0.32,1);--glass-letter-time:.25s;--glass-letter-ease:cubic-bezier(0.23,1,0.32,1)}
[data-glass-tempo=default]{--glass-swap-time:.38s;--glass-swap-ease:cubic-bezier(.2,.8,.2,1);--glass-letter-time:.4s;--glass-letter-ease:ease-out}`

/** A rubber band: a short pull follows almost one to one, a long one nears `limit` and never reaches it. */
export function rubberBand(offset: number, limit: number, resistance = 0.55) {
  if (!(limit > 0)) return 0
  return Math.sign(offset) * limit * (1 - 1 / ((Math.abs(offset) * resistance) / limit + 1))
}

/**
 * The gooey popup: a surface (a list, a menu, a popover) that swells out of its anchor as one
 * body of glass, holds on by a neck that thins and snaps, and plays the same motion backwards to
 * close. Used by GlassPopup (`glass-popup.tsx`). These values are the look: do not tune them casually.
 */
export const GOOEY = {
  /** How heavy the two halves are. Heavier glass is thrown less by a jolt and swings back slower. */
  weight: 6,
  /** The panel opening: speed, and damping (below 1 it overshoots as it lands). */
  openSpeed: 11,
  openDamping: 1,
  /** Closing replays the opening backwards, at closeSpeed / openSpeed × its pace (equal = the same pace). */
  closeSpeed: 26,
  /** The panel lets go of the trigger once it is this far open (0–1). */
  detachAt: 0.1,
  /** How fast the neck thins once it lets go (lower = a slower snap). */
  snapSpeed: 5.6,
  /** Bridge softness in px at full strength, and how far the panel leans back towards the trigger. */
  neckSoftness: 50,
  neckPull: 11,
  /** The jolt when the neck snaps: its strength, how fast it swings, how soon it dies out (higher = sooner). */
  kick: 6,
  recoilSpeed: 4,
  recoilDamping: 1,
  /** How far each half is thrown by a jolt, and how far the trigger sags while attached (px). */
  triggerJolt: 0,
  panelJolt: 0,
  triggerSag: 6,
  /** The list: how far open the panel is when the first option appears (0–1), the delay between options and each one's fade (seconds). */
  itemsAt: 0.85,
  itemsGap: 0.06,
  itemsFade: 0.22,
  /**
   * Small controls only: a single icon, or a label of about five letters (up to roughly twice as
   * wide as they are tall). The bridge is as wide as the whole control there, so it gets its own
   * softness in px (in place of neckSoftness), a fade of that softness towards the control's far
   * edge (0–1, and how far in it recovers, × the height) and a neck no thinner than this × the
   * height, at first and once it has gathered. Wider controls keep the values above.
   */
  smallNeckSoftness: 14,
  smallEdgeFade: 1,
  smallEdgeReach: 0.5,
  smallNeck: 0.6,
  smallNeckWide: 1.2,
}

/**
 * The morphing popup: a control that becomes its surface. The surface (Card's glass, as in the
 * gooey popup) comes out over the control itself: round all the way, a little past its own box,
 * then settled, while the control lets go of its label and its glass gives way to the card. The
 * surface's content comes into focus inside it as it grows. Closing is a calmer motion of its
 * own: the content goes first and the surface slides back into the control, slowing as it lands. Used by GlassPopup with `opening: 'morph'` (`glass-popup.tsx`). These values are the
 * look: do not tune them casually.
 */
export const MORPH = {
  /** The side that grows the most: its speed, and damping (below 1 it lands past the surface and comes back). */
  openSpeed: 30,
  openDamping: 1,
  /** The other side follows on a slower spring with more bounce. */
  crossSpeed: 16,
  crossDamping: 0.58,
  /**
   * While the first side runs ahead of the other, the glass is this much thinner across (× how
   * far ahead, 0–1); as the other catches up and passes it, as much wider.
   */
  pinch: 0,
  /** Corners, frost and the content's focus follow at this speed, without a bounce. */
  calmSpeed: 12,
  /** Closing replays the opening backwards, at this × its pace. */
  closePace: 1.7,
  /** The control's label is gone once the surface is this far out (0–1). */
  labelOut: 0.02,
  /** The content fades in with the calm follow, and is fully visible once that is this far (0–1). */
  contentFade: 0.75,
  /** How soft the label gets as it goes, and the content as it starts (a blur, CSS px). */
  labelBlur: 0,
  contentBlur: 5.5,
  /** How much of the surface's growth the content takes: 1 = it is as small as the glass is, 0 = full size from the start, only cut to the glass. */
  zoom: 1,
  /**
   * Not gooey: the surface and the control are two shapes laid over each other, with a clean
   * edge where they meet. `gooey: 1` melts them there instead, by `softness` CSS px.
   */
  gooey: 0,
  softness: 40,
  /** How the surface starts, in the control's middle: 0 = a circle as tall as the control, 1 = the control's own box. */
  seed: 1,
  /** It stays round all the way until the calm follow is this far (0–1); its own corners come after. */
  cornersFrom: 0.3,
  /**
   * Its weight. At the press the control is thrown down (`kick`: how hard; `throw`: how far a
   * throw of 1 carries it, CSS px) and swings back at `swingSpeed`, dying out by `swingDamping`
   * (below 1 it swings to and fro). Heavier glass is thrown less and swings slower.
   */
  weight: 8,
  kick: 8,
  swingSpeed: 17.5,
  swingDamping: 0.6,
  throw: 80,
  /** The surface comes out this long after the press (seconds): the control is thrown first. */
  openDelay: 0.1,
  /**
   * The surface's way into place: as it grows it is carried up to `drop` CSS px above its place
   * (negative: below), and comes down `dropDelay` seconds after the press on a soft spring
   * (`dropSpeed`; `dropDamping` 1 = no bounce). 0 px = it grows where it is.
   */
  drop: 60,
  dropDelay: 0.2,
  dropSpeed: 9,
  dropDamping: 1,
  /** Asked to close, the surface stays as it is this long (seconds) before it goes back in. */
  closeDelay: 0,
  /**
   * `closeSoft: 1`: closing is a motion of its own (`0`: the opening played backwards). The
   * surface goes back into the control on one spring with no bounce (`closeSpeed`), slowing as it
   * lands, and the control stays still: it is not thrown, does not swell and does not light up. The content
   * does not wait for the glass: it is gone `closeFade` seconds after the close begins. A choice's
   * light comes into the control with the surface and narrows to `closeGlowReach` (× the control's
   * height) as it does, so it does not flood the control. `closeKick`:
   * with the opening played backwards, how much of the throw the control takes once the surface
   * is back in (× `kick`; 0 = it stays still).
   */
  closeSoft: 1,
  closeSpeed: 14,
  closeFade: 0.12,
  closeGlowReach: 1,
  closeKick: 1,
  /** The control's own glass (clear, lit) gives way to the card's between these two points of the calm follow (0–1). */
  frostFrom: 0,
  frostTo: 0.05,
}

/**
 * The growing popup: a control whose glass becomes its menu. The control's own outline is thrown
 * towards where the menu lies (below, above or beside it) and swells into it as it goes: the edge
 * that leads runs on one spring and the size on another, on each of the two axes, so the edge on
 * the control's side is carried along behind the body before it comes back to its place, and the
 * glass lands past the menu and settles. On the way it is a pill, round all the way, and takes
 * the menu's own corners once it is there. The control's label goes at once and its clear glass gives
 * way to the card's early on; the menu's content comes into focus
 * under the glass a little larger than it is, from the edge by the control, and settles to its
 * size. Closing, every spring runs back as one: the shape shrinks into the control, box to box.
 * A close that is interrupted carries on from where it is, at the speed it has. It takes no light
 * from a press (GLOW is not used here). Used by GlassPopup with `opening: 'grow'`
 * (`glass-popup.tsx`). The opening is a native context menu's, measured frame by frame on a
 * screen recording (the box of the glass, its corners and the size of the content on every frame
 * of five openings) and played over this menu's own time; the springs below are the fits. The
 * growing shape itself, and what lies on it, came with Glass HQ's liquid-glass 0.0.2 (MIT,
 * https://github.com/Glass-HQ/liquid-glass). These values are the look: do not tune them casually.
 */
export const MENU = {
  /**
   * The pace of the opening, a spring's period in seconds (`open`) and its bounce: what lies on
   * the glass follows it (the label, the content, the frost, the corners). 0.94 settles in about
   * 0.59 s, as Popover's shape does.
   */
  open: 0.94,
  openBounce: 0.18,
  /** Closing: one spring for everything. 0.56 settles in about 0.42 s, as Popover's closing does. */
  close: 0.56,
  closeBounce: 0.1,
  /**
   * The shape, opening, along the way to the menu: the edge that leads (`reach`, a period in
   * seconds, and how far past the menu it lands, `reachBounce`) and the size (`size`,
   * `sizeBounce`). The size is there first and the edge lands past its place, so the whole body
   * is thrown past the menu and comes back.
   */
  reach: 0.43,
  reachBounce: 0.47,
  size: 0.33,
  sizeBounce: 0,
  /** The same across it: slower, and only a little past the menu. */
  reachAcross: 0.54,
  reachAcrossBounce: 0.28,
  sizeAcross: 0.58,
  sizeAcrossBounce: 0.2,
  /**
   * On the way the corners stay round: no tighter than `round` × the shape's shorter side (0.5: a
   * pill), until the pace is `roundFrom` of the way (0–1), easing to the menu's own corners by `roundUntil`.
   */
  round: 0.5,
  roundFrom: 0.55,
  roundUntil: 0.85,
  /** The control's label goes between these two points of the way (0–1), softening by `labelBlur` CSS px. */
  labelFrom: 0.01,
  labelTo: 0.12,
  labelBlur: 3,
  /** The menu's content shows between these two points, coming out of a blur of `contentBlur` CSS px (0 = none: the cheapest). */
  contentFrom: 0.3,
  contentTo: 0.7,
  /** Closing, the content does not wait for the glass: it is gone this long (seconds) after the close begins. */
  closeFade: 0.12,
  contentBlur: 8,
  /**
   * The content shows larger than it is by `contentZoom` (0.2: a fifth), from the edge by the
   * control, and is its own size by the end of the way; it starts to settle `contentZoomFrom` of the way along.
   */
  contentZoom: 0.22,
  contentZoomFrom: 0.45,
  /** The control's glass (clear, lit) gives way to the card's between these two points. */
  frostFrom: 0,
  frostTo: 0.3,
}

export const lerp =(a: number, b: number, t: number) => a + (b - a) * t
export const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]
export const rgbCss = (c: Rgb) => `rgb(${Math.round(c[0] * 255)} ${Math.round(c[1] * 255)} ${Math.round(c[2] * 255)})`

const isVisibleColor = (c: string) => !!c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c) && !/\/\s*0\)$/.test(c)

/** The colour an element sits on: the first ancestor with a painted background. */
export function surfaceColorOf(el: Element | null): string {
  for (let a = el; a; a = a.parentElement) {
    const c = getComputedStyle(a).backgroundColor
    if (isVisibleColor(c)) return c
  }
  return getComputedStyle(document.documentElement).colorScheme.includes('dark') ? 'black' : 'white'
}

/** The lens is designed 120 units tall; every optic below is in those units. */
export const DESIGN_HEIGHT = 120

/** The shader's uniforms for a row of droplets (GlassLens.droplets): four at most. */
const DROP_NAMES = ['uDrops[0]', 'uDrops[1]', 'uDrops[2]', 'uDrops[3]']

const VERTEX = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0.0, 1.0); }
`

// Two pictures of the surroundings mixed into the one the glass reads (MIRROR.fade). uMix: where
// the old picture lies from the new one, in its own widths and heights, and how much of the new one.
const MIX = `#version 300 es
precision highp float;
uniform sampler2D uWas, uNext;
uniform vec4 uMix;
out vec4 o;
void main() {
  vec2 st = gl_FragCoord.xy / vec2(textureSize(uNext, 0)) + uMix.xy;
  o = mix(textureLod(uWas, st, 0.0), texelFetch(uNext, ivec2(gl_FragCoord.xy), 0), uMix.z);
}
`

// One program for each set of parts that a glass on the page needs (PARTS, in createEngine): what is
// between the ifdefs is compiled in only for glass that has it. All of them draw the same, to the
// last bit: what a part is left out for reads the same without it, and uNever keeps the sums around
// it apart. (Measured on 32-bit floats with perf/kit/shader.mjs --float: do so again after a change
// here, a picture of 8 bits shows one pixel in a million.) The notes stand between its pieces and
// not in them: what is in a string goes to every visitor.
const FRAGMENT =
  `#version 300 es
precision highp float;
uniform vec2 uSize, uCenter, uHalf, uLightDir, uRoom;
` +
  // Where on the shared canvas this glass's own begins (px, from the bottom left; even numbers).
  `uniform vec2 uAt;
uniform float uUnit, uDevicePx, uRadius, uBevel, uBodyX, uBand, uFieldRadius;
` +
  // The body's four corners, where they differ (GlassLens.corners): top left, top right, bottom
  // right, bottom left. uCorners is their radius, uFieldCorners the radius the bend follows at each
  // (as uRadius and uFieldRadius, which all four equal on every other glass).
  `uniform vec4 uCorners, uFieldCorners;
#ifdef DROPS
` +
  // The droplet's place, its radius and the softness of its bridge.
  `uniform vec3 uDrop;
` +
  // More droplets (GlassLens.droplets), four at most: centre, radius, bridge softness.
  `uniform vec4 uDrops[4];
uniform float uDropCount;
#endif
` +
  // Never set, so always 0. Where a part is left out of the shape and of what this canvas covers, a
  // step that is never taken stands in its place (if (uNever > 0.0)): without the two a compiler
  // works the sums before them into those after them, and rounds the last bit another way.
  `uniform float uNever;
uniform vec4 uBlob;
uniform vec2 uBlobShape, uBlobNeck, uBlobFade;
uniform vec4 uBlobLine;
uniform float uRim, uCaustic, uInner, uTopRefl, uTopBase, uRimWidth, uFresnel;
uniform float uShadow, uShadowSoft, uShadowOffset, uShadowFlush;
uniform float uLightMix, uEdgeClear;
uniform vec3 uSurface, uColor, uBorder;
uniform float uBorderWidth, uBorderAlpha;
` +
  // An outline (GlassLens.outline): its colour and opacity, and its width.
  `uniform vec4 uOutline;
uniform float uOutlineWidth;
uniform sampler2D uBack, uFront;
uniform float uTextured, uRefract, uMag, uDisp, uBlurCenter, uBlurEdge, uBlurShift, uFrost, uFrostBlur, uFrostMix;
uniform float uFrostEdge, uSaturation, uBendCurve, uEdgeBand;
#ifdef BEND
uniform vec2 uRadial;
uniform vec4 uBezel;
#else
const vec2 uRadial = vec2(0.0);
const vec4 uBezel = vec4(0.0);
#endif
uniform float uBezelShine;
#ifdef FACE
#ifdef TAB
uniform vec4 uTab;
#else
const vec4 uTab = vec4(0.0, 0.0, 1.0, 0.0);
#endif
uniform vec4 uFace, uFaceBend, uFaceLight, uFaceCast;
` +
  // How much its light leans to the pointer's side; under 0, the light is the kit's own.
  `uniform float uFaceAim;
` +
  // How much of the glass is the face (under 1: laid over the lens's own), how far its frost gathers,
  // and how far past the body it fades out over a blob.
  `uniform vec3 uFaceMore;
` +
  // Coloured glass: its colour and how much of it. How far the rim parts the colours; 1 = corners that ease into the edges.
  `uniform vec4 uFaceTint;
uniform vec2 uFaceMade;
` +
  // The frame of a Card on another glass (GlassLens.frame): its light, its dark line; how much of it the body takes; 1 = there is one.
  `uniform vec4 uFrame;
uniform vec2 uFrameOn;
` +
  // The frost of glass on which only the light changes, kept from the frames before (KEEP in the
  // engine): one colour a layer, the 32 bits of a value in the four bytes of a texel, so that what is
  // read is what was worked out, to the last bit. uKept.x: 0 = there is none, 1 to 3 = this draw writes
  // down that colour, 4 = this draw reads them. Then where that picture begins on the glass's canvas (px).
  `uniform vec3 uKept;
uniform highp sampler2DArray uKeptPic;
#endif
uniform vec4 uGlow;
uniform vec2 uGlowHalo;
uniform float uGlowBlob;
uniform vec4 uLight;
uniform vec4 uBlobMat;
uniform vec4 uBlobLook;
` +
  // The frost of large glass, worked out beforehand at a fraction of the size (FROST_PASS in the
  // engine). uFrostPass.x: 0 = no such picture, the frost is worked out here as ever; 1 = this draw
  // is that picture; 2 = this draw reads it. Then how many pixels one of its texels covers each
  // way, and 1 / (that x the picture's size), to find a pixel in it.
  `uniform sampler2D uFrostPic;
#ifdef PASS
uniform vec4 uFrostPass;
#else
const vec4 uFrostPass = vec4(0.0);
#endif
` +
  // How many halvings smaller the picture of the page was painted (BACK_SKIP in the engine): its
  // mip levels are read that many lower.
  `uniform float uBackSkip;
uniform float uCssPx;
uniform sampler2D uAround;
uniform vec4 uAroundBox;
uniform float uAroundScale, uReach;
uniform vec4 uMirror, uSeen;
uniform vec2 uBounce;
uniform float uFall, uSoft;
uniform vec2 uUnder;
` +
  // The glass this one melts into (COHESION), up to four, in this glass's design units. uNear: centre
  // (from the lens centre) and half size. uNearShape: corner radius, the radius its bend follows (as
  // uFieldRadius), the bridge's softness, bevel. What the two share across the bridge: uNearTint
  // (tint colour and how much of it covers clear glass, or the colour of tinted glass), uNearLine
  // (rim line colour and opacity), uNearLook (bend, 1 = clear, rim line width, cursor light angle),
  // uNearShade (shadow, its softness and offset, its design unit in this glass's), uNearMirror (as
  // uMirror.z, uReach and uSoft, and how much it mirrors, × this glass's) and the light of a press,
  // uNearGlow and uNearLight (as uGlow and uLight).
  // uNearPair: 1 = that glass's canvas lies over this one's; how joined the two are (0 = apart, 1 =
  // the bridge between them has some body: the light of a press on either fills both).
  `uniform float uNearCount;
uniform vec4 uNear[4], uNearShape[4], uNearTint[4], uNearLine[4], uNearLook[4], uNearShade[4], uNearMirror[4], uNearGlow[4], uNearLight[4];
uniform vec2 uNearPair[4];
` +
  // How far the light of a press runs into the glass it reaches before it has faded (× its half height).
  `uniform float uNearFade;
out vec4 outColor;

` +
  // design units -> texture uv (textures are uploaded flipped: top row at v = 1)
  `vec2 toUv(vec2 d) {
  vec2 q = d * uUnit;
  return clamp(vec2(q.x / uSize.x, 1.0 - q.y / uSize.y), vec2(0.0005), vec2(0.9995));
}
vec3 backdrop(vec2 st, float lod) {
  vec4 c = textureLod(uBack, st, max(lod - uBackSkip, 0.0));
  return c.rgb + (1.0 - c.a) * uSurface;
}
` +
  // What surrounds the glass (GlassLens.reflection), at a point of the canvas in design units and
  // blurred over spread. Where the picture is empty, or there is none, it is the surface colour.
  `vec3 around(vec2 d, float spread) {
  vec2 st = clamp((d - uAroundBox.xy) / uAroundBox.zw, vec2(0.002), vec2(0.998));
  vec4 c = textureLod(uAround, vec2(st.x, 1.0 - st.y), log2(max(spread * uAroundScale, 1.0)));
  return c.rgb + (1.0 - c.a) * uSurface;
}
#ifdef FACE
` +
  // The lifted lens of a tab bar (GlassTabBar): the optics of github.com/unzoid/liquid-glass (MIT,
  // notice in glass-tab-bar-motion.ts), its numbers as they stand, in CSS px. Two rays per point:
  // the bar and the page behind it pass round the lens, not magnified, pushed out past the rim
  // they were near (so the bar's own edge bends in towards the middle), while the labels on the
  // front layer are magnified and curl in at the rim.
  // uTab: how far the lens is up, its size with it, the magnification, 1 = dark glass.
  `float tabProfile(float within, float band) {
  float t = clamp(within / max(band, 1e-4), 0.0, 1.0);
  return 1.0 - sqrt(t * (2.0 - t));
}
float faceCover(float d, float px) {
  return 1.0 - smoothstep(-0.8 * px, 0.8 * px, d);
}
` +
  // A thin line that fades out from the edge towards positive d.
  `float faceLine(float d, float width, float px) {
  float line = 7.0 * (faceCover(d - width * 0.173, px) + faceCover(d - width * 0.827, px)) + 16.0 * faceCover(d - width * 0.5, px);
  return max(line / 30.0 - faceCover(d, px), 0.0);
}
` +
  // A gaussian edge: 0 far below x, 1 far above it.
  `float faceEdge(float x) {
  float a = abs(x) * 0.70710678;
  float t = 1.0 + a * (0.278393 + a * (0.230389 + a * (0.000972 + a * 0.078108)));
  float t2 = t * t;
  return 0.5 * (1.0 + sign(x) * (1.0 - 1.0 / (t2 * t2)));
}
float faceLuma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
` +
  // The light on a frosted face, from straight above: a faint shade inside the lit edge and along
  // the flanks, a sheen just inside the top and the bottom, and a thin line of light on the rim.
  `vec3 faceFinish(vec3 seen, vec2 n, float d, float px, vec2 light, float follow) {
` +
  // (Below 0: the kit's own light is laid on it instead, in main.)
  `  if (d <= -18.0 || follow < 0.0) return seen;
  float depth = max(-d, 0.0);
` +
  // (follow: how much of it comes from the pointer's side, on the glass that asks for it.)
  `  vec2 from = normalize(mix(vec2(0.0, -1.0), uLightDir, follow) + vec2(1e-4, 0.0));
  float facing = follow > 0.0 ? dot(n, from) : -n.y;
  float flank = 1.0 - abs(facing);
  float bump = depth < 7.0 ? smoothstep(0.0, 7.0, depth) : 1.0 - smoothstep(7.0, 18.0, depth);
  seen *= 1.0 - 0.019 * (max(facing, 0.0) * bump + flank * (1.0 - smoothstep(5.0, 17.0, depth)));
  float shine = abs(facing * facing * facing);
` +
  // The side the pointer is on is the lit one, the far side only answers it.
  `  shine *= mix(1.0, facing > 0.0 ? 2.8 : 0.6, follow);
  seen += (1.0 - seen) * light.y * shine * max(1.0 - depth / 6.0, 0.0);
  return min(seen + light.x * shine * faceLine(-d, 1.02, px) / max(faceCover(d, px), 1e-4), vec3(1.0));
}
` +
  // The dark line just outside the rim, over what lies there: darkest on the flanks.
  `float faceHairline(vec3 page, vec2 n, float d, float px, vec2 dark) {
  return faceLine(d, 0.85, px) * min(dark.x * mix(dark.y, 1.0, 1.0 - abs(n.y)) / max(faceLuma(page), 0.35), 0.9);
}
` +
  // A capsule: the way out at a point, and how far out it is.
  `vec3 tabField(vec2 p, vec2 h) {
  float r = min(h.x, h.y);
  vec2 v = p - clamp(p, r - h, h - r);
  float l = length(v);
  return vec3(l > 1e-4 ? v / l : vec2(0.0, -1.0), l - r);
}
vec2 tabUv(vec2 p) {
  return toUv(uCenter + vec2(uBodyX, 0.0) + p * uCssPx * uFaceCast.w);
}
vec3 tabSeen(vec2 p, vec2 h) {
  vec3 f = tabField(p, h);
  if (f.z >= 0.0) return backdrop(tabUv(p), 0.0);
  float within = -f.z;
  float size = 2.0 * min(h.x, h.y);
  float inner = min(60.0, 0.15 * size) * uTab.x * tabProfile(within, min(0.1 * size, 20.0) * uTab.x);
  float below = 9.0 * uTab.y * tabProfile(within + inner, 36.0);
  vec3 ground = backdrop(tabUv(p + f.xy * (below * uTab.x - inner)), 0.0);
  float material = 0.2 * size * uTab.x * tabProfile(within, 0.16 * size);
  float content = 17.5 * uTab.x * tabProfile(within + material, 11.2);
  vec4 label = textureLod(uFront, tabUv((p - f.xy * (material + content)) / max(uTab.z, 1e-3)), 0.0);
` +
  // (On dark glass the ink takes some of the light behind it.)
  `  label.rgb = min(label.rgb + label.a * uTab.w * 0.62 * max(ground - 0.06, 0.0), vec3(label.a));
  return label.rgb + ground * (1.0 - label.a);
}
` +
  // What the lens shows at a point. (Its light, rim and shadow are the kit's own, or tabFace's.)
  `vec3 tabLens(vec2 p) {
  vec2 h = uHalf / (uCssPx * uFaceCast.w);
  float px = uDevicePx / (uCssPx * uFaceCast.w);
  vec3 f = tabField(p, h);
  vec2 n = f.xy;
  float depth = max(-f.z, 0.0);
  vec3 seen = tabSeen(p, h);
` +
  // The colours part along the rim: seven images, each in its share of the spectrum.
  `  if (depth < 14.0) {
    vec2 way = mat2(-0.258819, 0.965926, 0.965926, 0.258819) * n * (2.0 * min(h.x, h.y) * uTab.x / 57.0);
    vec3 w1 = tabSeen(p + way, h);
    vec3 c1 = tabSeen(p - way, h);
    vec3 w2 = tabSeen(p + 2.0 * way, h);
    vec3 c2 = tabSeen(p - 2.0 * way, h);
    vec3 w3 = tabSeen(p + 3.0 * way, h);
    vec3 c3 = tabSeen(p - 3.0 * way, h);
    vec3 parted = vec3(
      (w1.r + 2.0 * w2.r + 3.0 * w3.r) / 6.0,
      (3.0 * seen.g + 2.0 * (w1.g + c1.g) + w2.g + c2.g) / 9.0,
      (c1.b + 2.0 * c2.b + 3.0 * c3.b) / 6.0);
    seen = mix(seen, parted, (1.0 - depth / 14.0) * smoothstep(0.0, px, depth) * uTab.x);
  }
  return seen;
}
` +
  // The lens over a bar with a frosted face: its light goes with the bar's. Outside it, a soft ring
  // of shadow just past its lower edge, and a hairline round it.
  `vec4 tabFace(vec2 p) {
  vec2 h = uHalf / uCssPx;
  float px = uDevicePx / uCssPx;
  vec3 f = tabField(p, h);
  vec2 n = f.xy;
  float d = f.z;
  float cover = faceCover(d, px);
  float dark = 0.0;
  if (cover < 1.0) {
    float sigma = mix(1.0, 3.0, uTab.x);
    float drop = tabField(p - vec2(0.0, 8.0), h).z;
    dark = 0.1 * uTab.x * (faceEdge((drop + 4.0) / sigma) - faceEdge(drop / sigma));
    dark += min((1.45 + 0.6 * abs(n.y)) * faceHairline(backdrop(toUv(uCenter + vec2(uBodyX, 0.0) + p * uCssPx), 0.0), n, d, px, uFaceLight.zw), 0.95) * uTab.x * (1.0 - dark);
  }
  if (cover <= 0.0) return vec4(0.0, 0.0, 0.0, dark);
  vec3 seen = tabLens(p / uFaceCast.w);
  float depth = max(-d, 0.0);
  float weight = uTab.x * (1.0 - smoothstep(0.16, 0.4, depth / min(h.x, h.y)));
  if (weight > 0.0) {
    vec3 lit = faceFinish(seen, n, d, px, uFaceLight.xy, uFaceAim);
    lit *= 1.0 - min(faceLine(-d, px * 0.9, px) / max(cover, 1e-4), 1.0) * mix(0.16, 0.07 * (1.0 - abs(n.y)), uTab.w);
    seen = mix(seen, lit, weight);
  }
  return vec4(seen * cover, cover + dark * (1.0 - cover));
}
#endif
` +
  // Frosted glass: the backdrop under a gaussian blur of deviation sigma (design units),
  // gathered from 32 taps on a golden-angle spiral out to 2.5 deviations. Each tap reads a
  // mip about as wide as the gap between taps, so the frost stays smooth while the backdrop moves.
  `vec3 frosted(vec2 p, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    float w = exp(-0.5 * r * r / (sigma * sigma));
    sum += backdrop(toUv(p + r * vec2(cos(a), sin(a))), lod) * w;
    total += w;
  }
  return sum / total;
}
` +
  // The sharp bend: the backdrop at p pushed by bend, its colours split slightly.
  `vec3 bent(vec2 p, vec2 bend, float split, float lod) {
  return vec3(
    backdrop(toUv(p + bend * (1.0 + split)), lod).r,
    backdrop(toUv(p + bend), lod).g,
    backdrop(toUv(p + bend * (1.0 - split)), lod).b);
}
float roundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
#ifdef FACE
` +
  // Corners that ease into the edges: a squircle at smoothing 0.8125, that of
  // github.com/unzoid/liquid-glass (corners.glsl, MIT, notice in glass-surface.tsx), its fit as it
  // stands. A corner of radius r keeps a circular arc in its middle and leaves it over a stretch that
  // reaches (1 + s) r along each edge; a side too short for that eases in less (s). psi: the angle
  // round the arc's centre from the edge's own axis. Returns rho / r and its slope.
  `vec2 squircleTurn(float s, float psi) {
  float from = 1.5707963 - 0.7853982 * s;
  if (s < 1e-3 || psi <= from) return vec2(1.0, 0.0);
  float span = 1.5707963 + atan(s) - from;
  float root = sqrt(1.0 + s * s);
  float m1 = s * root * span;
  float k1 = s * s * (-0.76417 + s * (0.00658 + s * (1.63745 - 0.77474 * s)));
  float k2 = s * s * (0.29963 + s * (-0.15395 + s * (0.60184 + 0.57503 * s)));
  float u = clamp((psi - from) / span, 0.0, 1.0);
  float v = 1.0 - u;
  float bump = u * u * v * v;
  float bumps = 2.0 * u * v * v - 2.0 * u * u * v;
  float at = 1.0 + u * u * ((3.0 - 2.0 * u) * (root - 1.0) + (u - 1.0) * m1) + k1 * bump + k2 * bump * u;
  float slope = u * (6.0 * v * (root - 1.0) + (3.0 * u - 2.0) * m1) + k1 * bumps + k2 * (bumps * u + bump);
  return vec2(at, slope / span);
}
float squircle(vec2 p, vec2 b, float r, float much) {
  r = min(r, min(b.x, b.y));
  vec2 q = abs(p) - b + r;
  float edge = max(q.x, q.y) - r;
  if (r < 1e-3) return edge;
  vec2 s = clamp(b / r - 1.0, 0.0, 0.8125 * much);
  float span = length(q);
` +
  // The corner lies between the rays (1, -s.y) and (-s.x, 1).
  `  if (span < 1e-4 || q.y < -s.y * q.x || q.x < -s.x * q.y) return edge;
  float phi = atan(q.y, q.x);
  bool top = phi > 0.7853982;
  vec2 turn = squircleTurn(top ? s.x : s.y, top ? phi : 1.5707963 - phi);
  float slope = turn.y / turn.x;
  return max((span - r * turn.x) * inversesqrt(1.0 + slope * slope), edge);
}
#endif
` +
  // The body: a rounded box with a radius of its own in each corner. (The four distances agree
  // where the quadrants meet: away from a corner, a rounded box does not depend on its radius.)
  `float bodyRect(vec2 p, vec4 r) {
#ifdef FACE
  if (uFaceMade.y > 0.0) return squircle(p, uHalf, p.x < 0.0 ? (p.y < 0.0 ? r.x : r.w) : (p.y < 0.0 ? r.y : r.z), uFaceMade.y);
#endif
  return roundRect(p, uHalf, p.x < 0.0 ? (p.y < 0.0 ? r.x : r.w) : (p.y < 0.0 ? r.y : r.z));
}
float melt(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(a, b, h) - k * h * (1.0 - h);
}
` +
  // The glass shape: a pill body, smoothly unioned with a separating droplet.
  `float bodyShape(vec2 p) {
  float body = bodyRect(p - vec2(uBodyX, 0.0), uCorners);
#ifdef DROPS
  if (uDrop.y > 0.0) {
    float d = length(p - vec2(uDrop.x, 0.0)) - uDrop.y;
    float k = max(uDrop.z, 1e-3);
    float h = clamp(0.5 + 0.5 * (d - body) / k, 0.0, 1.0);
    body = mix(d, body, h) - k * h * (1.0 - h);
  }
` +
  // A row of droplets: each melts into the body and the droplets before it, so they leave as a chain.
  `  for (int i = 0; i < 4; i++) {
    if (float(i) >= uDropCount) break;
    body = melt(length(p - uDrops[i].xy) - uDrops[i].z, body, max(uDrops[i].w, 1e-3));
  }
#endif
  return body;
}
float blobRect(vec2 p) {
#ifdef FACE
  if (uFrameOn.y > 0.0) return squircle(p - uBlob.xy, uBlob.zw, uBlobShape.x, 1.0);
#endif
  return roundRect(p - uBlob.xy, uBlob.zw, uBlobShape.x);
}
` +
  // ...and with the optional second box (uBlobShape.y = its bridge softness, 0 = none).
  `float blobSoft(vec2 p) {
  float k = uBlobShape.y;
  if (uBlobNeck.y > 0.0) {
    float n = (p.x - uBlobNeck.x) / uBlobNeck.y;
` +
  // A peaked falloff: as the softness drops, the bridge thins into a thread before it breaks.
  `    k *= exp(0.2 - sqrt(n * n + 0.04));
  }
` +
  // On a small body the bridge belongs to the side that faces the second box: towards the far
  // edge the softness fades out (uBlobFade: how much, and how far in), or it raises a ridge there.
  `  if (uBlobFade.x > 0.0) {
    float back = smoothstep(-uHalf.y, -uHalf.y + 2.0 * uHalf.y * max(uBlobFade.y, 0.01), p.y * sign(uBlob.y));
    k *= mix(1.0, back, uBlobFade.x);
  }
  return max(k, 1e-3);
}
` +
  // The glass's own shape: the body, its droplet and its blob.
  `float selfShape(vec2 p) {
  float s = bodyShape(p);
#ifdef BLOB
  if (uBlobShape.y <= 0.0) return s;
  return melt(blobRect(p), s, blobSoft(p));
#else
  return s;
#endif
}
` +
  // A glass this one melts into (COHESION): a rounded box.
  `float nearBox(int i, vec2 p) {
  return roundRect(p - uNear[i].xy, uNear[i].zw, uNearShape[i].x);
}
` +
  // The shape: its own, melted into every glass within reach.
  `float shape(vec2 p) {
  float s = selfShape(p);
#if defined(NEAR) || defined(BLOB)
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uNearCount) break;
    s = melt(nearBox(i, p), s, max(uNearShape[i].z, 1e-3));
  }
#else
  if (uNever > 0.0) s = min(s, length(p) - uNever);
#endif
  return s;
}
` +
  // What casts the drop shadow: the body alone once a blob has a glass of its own.
  `float caster(vec2 p) {
  return uBlobShape.y > 0.0 && uBlobLine.z > 0.5 ? bodyShape(p) : shape(p);
}
` +
  // The body with corners at least as round as the bend is deep (see uBand in main).
  `float field(vec2 p) {
  float f = bodyRect(p - vec2(uBodyX, 0.0), uFieldCorners);
#ifdef BLOB
  if (uBlobShape.y > 0.0) f = melt(blobRect(p), f, blobSoft(p));
#endif
#ifdef NEAR
  for (int i = 0; i < 4; i++) {
    if (float(i) >= uNearCount) break;
    f = melt(roundRect(p - uNear[i].xy, uNear[i].zw, uNearShape[i].y), f, max(uNearShape[i].z, 1e-3));
  }
#endif
  return f;
}
` +
  // The reference darkens linear colour; on sRGB values the same factor is k^(1/2.2).
  `float dim(float k) { return pow(clamp(k, 0.0, 1.0), 1.0 / 2.2); }
vec3 dim(vec3 k) { return pow(clamp(k, 0.0, 1.0), vec3(1.0 / 2.2)); }
float height(vec2 p, float bevel) {
  float t = pow(clamp(-shape(p) / bevel, 0.0, 1.0), 1.0 / 1.4);
  return sqrt(1.0 - (1.0 - t) * (1.0 - t));
}
` +
  // Radial bend (the SVG card's): towards the centre, strongest at the rim, fading over the
  // half size. uRadial is the full bend per axis (design units); uEdgeBand / 0.35 = bendDepth.
  `float radialRatio(float d) {
  return clamp(1.0 - abs(d) / (min(uHalf.x, uHalf.y) * uEdgeBand / 0.35), 0.0, 1.0);
}
` +
  // d = shape(q): the caller has it already.
  `vec2 radialBend(vec2 q, float d) {
  vec2 c = q - vec2(uBodyX, 0.0);
  float k = pow(radialRatio(d), uBendCurve) * smoothstep(1.5 * uCssPx, -0.5 * uCssPx, d);
  return -c / max(length(c), 1e-4) * k * uRadial;
}
` +
  // Frost after the bend: every tap is bent on its own, and taps outside the glass are left
  // out (the SVG filter saw nothing beyond the card), so the rim keeps its colour.
  `vec3 frostedRadial(vec2 q, float dq, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    vec2 t = q + r * vec2(cos(a), sin(a));
` +
  // One shape per tap: it masks the tap and bends it.
  `    float dt = shape(t);
    float w = exp(-0.5 * r * r / (sigma * sigma)) * step(dt, 0.0);
    sum += backdrop(toUv(uCenter + t + radialBend(t, dt)), lod) * w;
    total += w;
  }
  return total > 1e-4 ? sum / total : backdrop(toUv(uCenter + q + radialBend(q, dq)), lod);
}
` +
  // How much of the frost this deep in the glass is read from the picture (0 = worked out here).
  // Within four of the picture's texels of the rim it is worked out in full: it changes too fast
  // there for a smaller picture. The picture fades in over the inner half of that band.
  `float frostDeep(float d) {
  if (uFrostPass.x < 1.5) return 0.0;
  float band = 4.0 * uFrostPass.y * uDevicePx;
  return 1.0 - smoothstep(-band, -0.5 * band, d);
}
vec3 frostPicture() {
  return texture(uFrostPic, (gl_FragCoord.xy - uAt) * uFrostPass.zw).rgb;
}

#ifdef FACE
vec4 spelled(float x) {
  highp uint bits = floatBitsToUint(x);
  return vec4(uvec4(bits, bits >> 8, bits >> 16, bits >> 24) & 255u) / 255.0;
}
float kept(int colour) {
  highp uvec4 b = uvec4(texelFetch(uKeptPic, ivec3(ivec2(gl_FragCoord.xy - uAt - uKept.yz), colour), 0) * 255.0 + 0.5);
  return uintBitsToFloat(b.x | b.y << 8 | b.z << 16 | b.w << 24);
}
` +
  // The frost of a frosted face: as frosted, averaged as colour^gamma (uFaceBend.w).
  `vec3 faceFrost(vec2 p, float sigma) {
  float lod = max(log2(sigma * 0.8 * uUnit) - 0.5, 0.0);
  vec3 sum = vec3(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float f = float(i) + 0.5;
    float r = sqrt(f / 32.0) * 2.5 * sigma;
    float a = f * 2.39996323;
    float w = exp(-0.5 * r * r / (sigma * sigma));
    sum += pow(max(backdrop(toUv(p + r * vec2(cos(a), sin(a))), lod), vec3(0.0)), vec3(uFaceBend.w)) * w;
    total += w;
  }
  return pow(sum / total, vec3(1.0 / uFaceBend.w));
}
` +
  // A frosted face at a point (design units) d from the rim, n the way out there. frost: what lies behind,
  // already bent and blurred. The tone, the colour around it caught by the rim, and the light.
  `vec3 faceGlass(vec3 frost, vec2 local, vec2 n, float d) {
  float px = uDevicePx / uCssPx;
  float dist = d / uCssPx;
  float within = max(-dist, 0.0);
  float halfMin = min(uHalf.x, uHalf.y) / uCssPx;
  float luma = faceLuma(frost);
  float most = max(max(frost.r, frost.g), frost.b);
  float chroma = most - min(min(frost.r, frost.g), frost.b);
  float saturation = uFace.w * (1.0 - 0.38 * smoothstep(0.12, 0.72, chroma));
` +
  // (No lift: clear glass, which has no tone of its own.)
  `  vec3 seen = uFace.x > 0.0 ? clamp(vec3(uFace.x + luma * (uFace.y - uFace.z * luma)) + (frost - luma) * saturation, 0.0, 1.0) : frost;
` +
  // The outermost point sees both sides of the edge.
  `  if (within < 1.0 && uFace.x > 0.0) {
    float outer = max(16.0, halfMin * 0.5) * tabProfile(within, max(16.0, halfMin * 0.4));
    seen = mix(seen, faceFrost(uCenter + local + n * outer * uCssPx, uFaceMore.y), 0.6 * (1.0 - within));
  }
  if (uFaceTint.a > 0.0) seen = mix(seen, clamp(uFaceTint.rgb * (0.75 + 0.5 * faceLuma(seen)), 0.0, 1.0), uFaceTint.a);
  vec3 lit = faceFinish(seen, n, dist, px, uFaceLight.xy, uFaceAim);
` +
  // Colour brighter than what is under the rim, up to 60px off, spills onto it.
  `  bool crisp = uFaceMore.y <= 0.0;
  float reach = min(crisp ? 5.0 : 12.0, 0.6 * halfMin);
  if (within < reach && uFaceAim >= 0.0) {
    float wash = 1.0 - within / reach;
    vec2 edge = uCenter + local - n * d;
    vec2 ray = n * 60.0 * uCssPx;
` +
  // (Read from the picture of the surroundings: the glass's own ends well before that.)
  `    float soft = uFaceMore.y * 1.6;
    vec3 nearby;
    if (crisp) {
` +
  // Sharp glass: a narrow fan of points, so that one stroke counts for little.
  `      vec2 side = vec2(-ray.y, ray.x) * 0.1;
      nearby = 0.24 * around(edge + ray * 0.24 - side, 0.0) + 0.22 * around(edge + ray * 0.4 + side, 0.0) + 0.2 * around(edge + ray * 0.57, 0.0) + 0.18 * around(edge + ray * 0.76 - side, 0.0) + 0.16 * around(edge + ray * 0.98 + side, 0.0);
    } else {
      vec3 far = around(edge + ray, soft);
      nearby = max(0.42 * around(edge + ray * 0.33, soft) + 0.34 * around(edge + ray * 0.66, soft) + 0.24 * far, 0.62 * far);
    }
    float hue = max(max(nearby.r, nearby.g), nearby.b) - min(min(nearby.r, nearby.g), nearby.b);
    if (hue > 0.008) {
      vec3 delta = max(nearby - around(edge, soft), vec3(0.0));
      float peak = max(max(delta.r, delta.g), delta.b);
      if (peak > 0.0) {
        float bevel = faceLine(-dist, 1.2, px) / max(faceCover(dist, px), 1e-4);
        vec2 off = (local - n * d - vec2(uBodyX, 0.0)) / uHalf;
        float glint = 1.0 - smoothstep(0.0, 0.75, abs(dot(off, vec2(-n.y, n.x))));
        lit += (1.0 - lit) * delta * (crisp ? 0.55 : inversesqrt(0.05 + peak)) * smoothstep(0.008, 0.075, hue) * (0.3 * wash * wash + (0.66 + 0.2 * glint) * bevel);
      }
    }
  }
  return lit;
}
#endif
void main() {
` +
  // The frost's own pass draws one texel for every uFrostPass.y pixels each way, and a little
  // past the rim, so that a pixel on the rim finds its neighbours in the picture.
  `  bool pre = uFrostPass.x > 0.5 && uFrostPass.x < 1.5;
  vec2 fc = gl_FragCoord.xy - uAt;
  if (pre) fc *= uFrostPass.y;
  float frostReach = pre ? 1.0 + 2.0 * uFrostPass.y * uDevicePx : 1.0;
  vec2 px = vec2(fc.x, uSize.y - fc.y);
  vec2 local = px / uUnit - uCenter;
  float dist = shape(local);
#ifdef FACE
  bool faced = uFaceBend.x > 0.0;
` +
  // Laid over the lens's own glass: that one is drawn too, and has the frost's own pass to itself.
  `  bool blends = faced && uFaceMore.x < 1.0;
  if (faced && uTab.x > 0.0) {
    outColor = pre ? vec4(0.0) : tabFace((local - vec2(uBodyX, 0.0)) / uCssPx);
    return;
  }
#endif

` +
  // Melted into other glass (COHESION), both canvases draw one body: each its own side of the line
  // where the two glasses are as near (side: how much nearer the nearest neighbour is here). What
  // the look depends on is shared across the bridge: a neighbour takes r / (1 + Σ r) of it, none
  // deep in this glass, half on that line, all of it deep in its own glass. Both canvases work out
  // the same values on the line, so it does not show. Without neighbours, each is this glass's own.
  `  float side = -1.0;
  float share = 1.0;
  float mine = dist;
  float nearTotal = 1.0;
  float nearT[4] = float[4](0.0, 0.0, 0.0, 0.0);
  float nearD[4] = float[4](0.0, 0.0, 0.0, 0.0);
  float scale = 1.0;
  float bevel = uBevel;
  float refract = uRefract;
  float blurShift = uBlurShift;
  float shadowAmount = uShadow;
  float shadowSoft = uShadowSoft;
  float shadowOffset = uShadowOffset;
  float ny = local.y / uHalf.y;
  float nx = (local.x - uBodyX) / uHalf.x;
  float ly = local.y;
  vec2 lightDir = uLightDir;
  vec3 lineColor = uBorder;
  float lineAlpha = step(1e-4, uBorderWidth) * uBorderAlpha;
  float lineWidth = uBorderWidth;
  vec3 mirrorShape = vec3(uMirror.z, uReach, uSoft);
  float glowNear = 0.0;
  float lightNear = 0.0;
  float ownLight = 1.0;
  if (uNearCount > 0.0) {
    mine = selfShape(local);
    float nearest = 1e9;
    float sumScale = 1.0;
    float sumBevel = uBevel;
    float sumRefract = uRefract;
    vec3 sumShadow = vec3(uShadow, uShadowSoft, uShadowOffset);
    vec3 sumPlace = vec3(ny, nx, ly);
    vec2 sumDir = uLightDir;
    vec3 sumLine = uBorder * lineAlpha;
    float sumAlpha = lineAlpha;
    float sumWidth = uBorderWidth * lineAlpha;
    vec3 sumMirror = mirrorShape;
    float apartAll = 0.0;
    float glowJoined = 0.0;
    float lightJoined = 0.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      float d = nearBox(i, local);
      nearD[i] = d;
      nearest = min(nearest, d);
` +
  // How far this point has gone over to the neighbour: 0 to 1 across the bridge's softness.
  `      float t = clamp(0.5 + (mine - d) / max(uNearShape[i].z, 1e-3), 0.0, 1.0);
      nearT[i] = t;
      float r = t / max(1.0 - t, 1e-4);
      nearTotal += r;
      vec4 n = uNear[i];
      sumScale += r * uNearShade[i].w;
      sumBevel += r * uNearShape[i].w;
      sumRefract += r * uNearLook[i].x;
      sumShadow += r * uNearShade[i].xyz;
      sumPlace += r * vec3((local.y - n.y) / n.w, (local.x - n.x) / n.z, local.y - n.y);
      sumDir += r * vec2(cos(uNearLook[i].w), sin(uNearLook[i].w));
      float a = uNearLine[i].w;
      sumLine += r * a * uNearLine[i].rgb;
      sumAlpha += r * a;
      sumWidth += r * a * uNearLook[i].z;
      sumMirror += r * uNearMirror[i].xyz;
` +
  // The light of a press on either glass: shared like the rest while they are apart, and all of
  // it everywhere once they are joined, so it runs on through the whole body.
  // ...fading as it goes deeper into this glass from the line between them, as a reflection would.
  `      float join = uNearPair[i].y * exp(-max(d - mine, 0.0) / max(uHalf.y * uNearFade, 0.5));
      float apart = r * (1.0 - join);
      apartAll += apart;
      vec2 gd = (local - uNearGlow[i].xy) / max(uNearGlow[i].z, 1.0);
      float glow = uNearGlow[i].w * exp(-dot(gd, gd));
      float light = uNearLight[i].w * max(1.0 - length(local - uNearLight[i].xy) / max(uNearLight[i].z, 1e-3), 0.0);
      glowNear += apart * glow;
      lightNear += apart * light;
      glowJoined += join * glow;
      lightJoined += join * light;
    }
    side = mine - nearest;
    share = clamp(0.5 - side / (4.0 * uDevicePx), 0.0, 1.0);
` +
  // Lengths built into the look (in design units) follow the shared design unit.
  `    scale = sumScale / nearTotal;
    bevel = sumBevel / nearTotal;
    refract = sumRefract / nearTotal;
    blurShift = uBlurShift + log2(max(scale, 1e-3));
    shadowAmount = sumShadow.x / nearTotal;
    shadowSoft = sumShadow.y / nearTotal;
    shadowOffset = sumShadow.z / nearTotal;
    ny = sumPlace.x / nearTotal;
    nx = sumPlace.y / nearTotal;
    ly = sumPlace.z / nearTotal;
    if (dot(sumDir, sumDir) > 1e-6) lightDir = normalize(sumDir);
    lineAlpha = sumAlpha / nearTotal;
    if (sumAlpha > 1e-4) {
      lineColor = sumLine / sumAlpha;
      lineWidth = sumWidth / sumAlpha;
    }
    mirrorShape = sumMirror / nearTotal;
    glowNear = glowNear / nearTotal + glowJoined;
    lightNear = lightNear / nearTotal + lightJoined;
    ownLight = 1.0 - apartAll / nearTotal;
  }

` +
  // How much of the glass is here (mask), and how much of it this canvas draws (cover). Past the
  // line, the neighbour's own canvas draws the body: here only this glass's share of the shadow the
  // two cast together. Along the line the two canvases cross-fade over a few px: the one beneath
  // draws its glass a little past the line, and the one above fades in over it, so what little the
  // two pictures differ by (each blurs its own picture of the page) does not show as a line.
  `  float aa = max(fwidth(dist), 1e-4);
#ifdef FACE
  if (faced && !blends) aa = 0.8 * uDevicePx;
#endif
  float mask = 1.0 - smoothstep(-aa, aa, dist);
  float cover = 1.0;
#ifdef NEAR
  if (uNearCount > 0.0) {
    float fade = 4.0 * uCssPx;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      float s = mine - nearD[i];
      if (uNearPair[i].x > 0.5) cover *= step(s, fade + 2.0 * uDevicePx);
      else cover *= smoothstep(fade, -fade, s);
    }
  }
#else
  if (uNever > 0.0) cover *= uNever;
#endif
` +
  // Where the glass covers the pixel whole, nothing of what lies outside it shows: neither the
  // shadow nor the lines beyond the edge are worked out there.
  `  bool bare = !pre && mask * cover < 1.0;

` +
  // Drop shadow: tight + ambient, kept near the glass, faded before the canvas edge.
  // (uRoom: what the canvas keeps at its sides and top for the glass alone. The shadow ends before it.)
  `  float border = min(min(px.x - uRoom.x, px.y - uRoom.y), min(uSize.x - px.x - uRoom.x, uSize.y - px.y));
` +
  // One glass over the other, the upper one's shadow falls across the line between the two, onto
  // the lower one's side, and the shared place (ny) there says "above my middle: no shadow": the
  // shadow would stop at the line. So stacked glasses each cast their own shadow whole, on both
  // sides of the line, as two that have not melted do (see share below). stacked: 0 for glasses
  // side by side, where nothing of this is done, to 1 for one right over the other.
  `  float stacked = 0.0;
#ifdef NEAR
  if (bare && uNearCount > 0.0) {
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      vec4 n = uNear[i];
      float gapX = abs(n.x - uBodyX) - uHalf.x - n.z;
      float gapY = abs(n.y) - uHalf.y - n.w;
      stacked = max(stacked, smoothstep(0.0, 1.0, (gapY - gapX) / max(min(uHalf.y, n.w), 1e-3)));
    }
  }
#endif
  float sh = 0.0;
  bool shaded = bare && (uShadow > 0.0 || uNearCount > 0.0);
#ifdef FACE
` +
  // (A face casts its own, below.)
  `  if (faced && !blends) shaded = false;
#endif
  if (shaded) {
    float vFade = smoothstep(-0.1, 0.9, ny) * 0.92 + 0.08;
` +
  // (uShadowFlush: the shadow is whole from the edge on, with no lighter band between it and the glass.)
  `    float outside = mix(smoothstep(-4.0 * scale, 14.0 * scale, dist), 1.0, uShadowFlush);
    float near = 1.0 - smoothstep(-6.0 * scale, shadowSoft, caster(local - vec2(0.0, shadowOffset)));
    float far = 1.0 - smoothstep(-10.0 * scale, shadowSoft * 1.5, caster(local - vec2(0.0, shadowOffset * 1.6)));
    sh = clamp((near + far) * shadowAmount * vFade * outside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
    if (stacked > 0.0) {
      bool alone = uBlobShape.y > 0.0 && uBlobLine.z > 0.5;
      vec2 nearAt = local - vec2(0.0, uShadowOffset);
      vec2 farAt = local - vec2(0.0, uShadowOffset * 1.6);
      float ownNear = 1.0 - smoothstep(-6.0, uShadowSoft, alone ? bodyShape(nearAt) : selfShape(nearAt));
      float ownFar = 1.0 - smoothstep(-10.0, uShadowSoft * 1.5, alone ? bodyShape(farAt) : selfShape(farAt));
      float ownFade = smoothstep(-0.1, 0.9, local.y / uHalf.y) * 0.92 + 0.08;
      float ownOutside = mix(smoothstep(-4.0, 14.0, mine), 1.0, uShadowFlush);
      float own = clamp((ownNear + ownFar) * uShadow * ownFade * ownOutside, 0.0, 0.85) * smoothstep(0.0, 14.0, border);
      sh = mix(sh, own, stacked);
    }
  }
  vec4 outsideCol = vec4(0.0, 0.0, 0.0, 1.0 - dim(1.0 - sh));
#ifdef FACE
  if (faced && bare) {
    float shade = uFaceCast.z * (1.0 - faceEdge(caster(local - vec2(0.0, uFaceCast.x * uCssPx)) / (uFaceCast.y * uCssPx)));
    float d = dist / uCssPx;
    if (d < 2.5 && uFaceLight.z > 0.0) {
      float e = 0.5 * uCssPx;
      vec2 n = normalize(vec2(shape(local + vec2(e, 0.0)) - dist, shape(local + vec2(0.0, e)) - dist) + 1e-6);
      shade += (1.0 - shade) * faceHairline(backdrop(toUv(uCenter + local), 0.0), n, d, uDevicePx / uCssPx, uFaceLight.zw);
    }
    outsideCol = mix(outsideCol, vec4(0.0, 0.0, 0.0, shade), uFaceMore.x);
  }
` +
  // Where the frame of a Card goes: all of the shape, or what came out of the body.
  `  float frameHere = uFrameOn.y > 0.0 ? max(uFrameOn.x, uBlobShape.y > 0.0 ? smoothstep(-2.0, 8.0, bodyRect(local - vec2(uBodyX, 0.0), uCorners)) : 0.0) : 0.0;
  vec2 frameOut = vec2(0.0, -1.0);
#ifdef FRAME
  if (frameHere > 0.0 && dist > -18.0 * uCssPx && dist < 2.5 * uCssPx) {
    float e = 0.5 * uCssPx;
    frameOut = normalize(vec2(shape(local + vec2(e, 0.0)) - shape(local - vec2(e, 0.0)), shape(local + vec2(0.0, e)) - shape(local - vec2(0.0, e))) + 1e-6);
    float line = frameHere * faceHairline(backdrop(toUv(uCenter + local), 0.0), frameOut, dist / uCssPx, uDevicePx / uCssPx, uFrame.zw);
    outsideCol = vec4(0.0, 0.0, 0.0, line) + outsideCol * (1.0 - line);
  }
#endif
#endif

` +
  // Glow (see below): its strength here. It stays inside the glass unless a halo is asked for
  // (uGlowHalo: 1 = around the body, 2 = around the blob; and how much).
  `  float glowAt = 0.0;
  if (uGlow.w > 0.0) {
    vec2 gd = (local - uGlow.xy) / max(uGlow.z, 1.0);
    glowAt = uGlow.w * exp(-dot(gd, gd));
    if (uGlowHalo.x > 0.5) {
` +
  // Past that edge it brightens the page the same way: the page's own colour at its
  // brightest, laid over just thick enough to lift the surface colour to L^(1 / (1 + halo)).
  `      float edgeDist = uGlowHalo.x > 1.5 ? roundRect(local - uBlob.xy, uBlob.zw, uBlobShape.x) : bodyRect(local - vec2(uBodyX, 0.0), uCorners);
      float halo = glowAt * uGlowHalo.y * exp(-max(edgeDist, 0.0) / 28.0) * smoothstep(0.0, 14.0, border);
      float pageL = max(dot(uSurface, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
      float pageMax = max(max(uSurface.r, uSurface.g), uSurface.b);
      float cover = clamp((pow(pageL, 1.0 / (1.0 + halo)) / pageL - 1.0) * pageMax / max(1.0 - pageMax, 1e-3), 0.0, 1.0);
      outsideCol = vec4(uSurface / max(pageMax, 1e-3) * cover, cover + outsideCol.a * (1.0 - cover));
    }
  }

` +
  // Outside the glass the shadow (and the halo) is the whole pixel: about half of every canvas
  // stops here, before the bevel, the bend and the light are worked out.
  `  if (uNearCount > 0.0) {
` +
  // (Stacked, each casts its own shadow on both sides: see stacked above.)
  `    outsideCol *= stacked > 0.0 ? mix(share, 1.0, stacked) : share;
    if (cover <= 0.0 && !pre) {
      outColor = outsideCol * (1.0 - mask);
      return;
    }
  }
  if (mask <= 0.0 && !pre) {
    outColor = outsideCol;
    return;
  }

#ifdef FACE
  vec3 faceBody = vec3(0.0);
  float faceShare = blends ? uFaceMore.x * (uBlobShape.y > 0.0 ? 1.0 - smoothstep(-2.0, uFaceMore.z, bodyRect(local - vec2(uBodyX, 0.0), uCorners)) : 1.0) : 1.0;
  if (faced && faceShare > 0.0 && !(pre && blends)) {
    float e = 0.5 * uCssPx;
    vec2 n = normalize(vec2(shape(local + vec2(e, 0.0)) - shape(local - vec2(e, 0.0)), shape(local + vec2(0.0, e)) - shape(local - vec2(0.0, e))) + 1e-6);
    float halfMin = min(uHalf.x, uHalf.y);
    float pull = halfMin * uFaceBend.y * tabProfile(max(-dist, 0.0), clamp(uFaceBend.x * uCssPx, uCssPx, halfMin));
    float deep = pre || blends ? 0.0 : frostDeep(dist);
    vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
    if (uKept.x > 3.5) frost = vec3(kept(0), kept(1), kept(2));
    else if (deep < 1.0) {
      vec2 at = uCenter + local;
      vec3 here = uFaceMore.y > 0.0 ? faceFrost(at - n * pull, uFaceMore.y) : backdrop(toUv(at - n * pull), 0.0);
      float parted = uFaceMade.x * pull / max(halfMin * uFaceBend.y, 1e-3);
      if (parted > 0.001) {
        vec2 red = at - n * pull * (1.0 - parted);
        vec2 blue = at - n * pull * (1.0 + parted);
        here.r = uFaceMore.y > 0.0 ? faceFrost(red, uFaceMore.y).r : backdrop(toUv(red), 0.0).r;
        here.b = uFaceMore.y > 0.0 ? faceFrost(blue, uFaceMore.y).b : backdrop(toUv(blue), 0.0).b;
      }
      frost = mix(here, frost, deep);
    }
    if (pre) {
      outColor = vec4(frost, 1.0);
      return;
    }
` +
  // (Nothing up to here has read a light, or what surrounds the glass: KEEP counts on it.)
  `    if (uKept.x > 0.5 && uKept.x < 3.5) {
      outColor = spelled(uKept.x < 1.5 ? frost.r : uKept.x < 2.5 ? frost.g : frost.b);
      return;
    }
    vec3 face = faceGlass(frost * (1.0 - uFaceBend.z), local, n, dist);
    faceBody = face;
    if (uFaceAim >= 0.0) {
` +
  // The light of a press is the kit's own (GLOW, LIGHT).
  `      float glow = glowAt;
      if (uNearCount > 0.0) glow = glow * ownLight + glowNear;
      float faceL = max(faceLuma(face), 1e-4);
      face *= pow(faceL, 1.0 / (1.0 + glow)) / faceL;
      float white = uLight.w > 0.0 ? uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0) : 0.0;
      if (uNearCount > 0.0) white = white * ownLight + lightNear;
      face = mix(face, vec3(1.0), min(white, 1.0));
#ifdef LIT
      if (!blends) {
        outColor = mix(outsideCol, vec4(clamp(face, 0.0, 1.0), 1.0), mask * cover);
        return;
      }
      faceBody = face;
#else
      outColor = mix(outsideCol, vec4(clamp(face, 0.0, 1.0), 1.0), mask * cover);
      return;
#endif
    }
  }
#endif

#ifdef LIT
` +
  // The lighting belongs to the body. A melted blob takes none of it (no reflection, inner
  // shading, rim light or caustic): its face stays flat, and the light fades out where it begins.
  `  float lit = 1.0;
  if (uBlobShape.y > 0.0) lit = 1.0 - smoothstep(-2.0, 8.0, bodyRect(local - vec2(uBodyX, 0.0), uCorners));
` +
  // A blob with a glass of its own: its tint, frost and bend take over where the light leaves.
  `  float own = (1.0 - lit) * uBlobLine.z;
  float frostCover = mix(uFrost, uBlobMat.x, own);
  float frostBlur = mix(uFrostBlur, uBlobMat.y, own);
  float bendCurve = mix(uBendCurve, uBlobMat.z, own);
  float edgeBand = mix(uEdgeBand, uBlobMat.w, own);

` +
  // Surface normal from the bevel height field.
  `  float e = 1.25 * scale;
  float h = height(local, bevel);
  vec2 grad = vec2(height(local + vec2(e, 0.0), bevel) - h, height(local + vec2(0.0, e), bevel) - h) / e;
  vec3 normal = normalize(vec3(-grad * 42.0 * scale, 1.0));
  float depth = clamp(1.0 - h, 0.0, 1.0);
  float edge = 1.0 - smoothstep(0.0, bevel * edgeBand, -dist);
  vec2 dir = normalize(vec2(shape(local + vec2(e, 0.0)) - dist, shape(local + vec2(0.0, e)) - dist) + 1e-6);

  vec3 glass;
#ifdef FACE
  if (faced && !blends) {
` +
  // Under the kit's own light: everything below is what liquid glass gets.
  `    glass = faceBody;
  } else if (uTab.x > 0.0) {
    glass = tabLens((local - vec2(uBodyX, 0.0)) / (uCssPx * uFaceCast.w));
  } else
#endif
  if (uTextured > 0.5 && uBezel.x > 0.0) {
` +
  // Bezel bend (Glisse's optics, MIT). uBezel: the bevel's width, the pull at the very edge
  // (design units), the zoom, and how far apart the colours are read along the pull.
  // The way in from the rim turns smoothly round each corner: that of a shape whose corners
  // are at least as round as the bevel is wide (the field; see uFieldRadius).
  `    float fd = field(local);
    vec2 way = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
    float x = clamp(-dist / uBezel.x, 0.0, 1.0);
    float pull = uBezel.y * (1.0 - sqrt((2.0 - x) * x));
    vec2 middle = uCenter + vec2(uBodyX, 0.0);
    vec2 base = middle + (local - vec2(uBodyX, 0.0)) / uBezel.z - way * pull;
    vec2 spread = way * pull * uBezel.w;
` +
  // (Read apart by under a fifth of a device px, the colours are one reading.)
  `    bool split = dot(spread, spread) * uUnit * uUnit >= 0.04;
    if (frostBlur > 0.0 && dist < frostReach) {
` +
  // Frosted: each colour gathers its own patch, where the weight of its readings lies.
  // (Deep in large glass it is read from the frost's own picture, as on every other bend.)
  `      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) {
        vec3 here = split
          ? vec3(frosted(base + spread * 0.7778, frostBlur).r, frosted(base, frostBlur).g, frosted(base - spread * 0.7778, frostBlur).b)
          : frosted(base, frostBlur);
        frost = mix(here, frost, deep);
      }
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = frost;
    } else if (split) {
` +
  // Seven readings along the bend: red weighted to the far end, blue to the near, green
  // between, each as soft as the readings are apart, so the colours run into each other.
  `      float wide = max(log2(max(length(spread) * uUnit / 3.0, 1.0)), 0.0);
      vec3 a = backdrop(toUv(base + spread), wide);
      vec3 b = backdrop(toUv(base + spread * 0.6667), wide);
      vec3 c = backdrop(toUv(base + spread * 0.3333), wide);
      vec3 d = backdrop(toUv(base), wide);
      vec3 f = backdrop(toUv(base - spread * 0.3333), wide);
      vec3 g = backdrop(toUv(base - spread * 0.6667), wide);
      vec3 k = backdrop(toUv(base - spread), wide);
      glass = vec3(
        (a.r + b.r * 0.6667 + c.r * 0.3333) * 0.5,
        (b.g * 0.3333 + c.g * 0.6667 + d.g + f.g * 0.6667 + g.g * 0.3333) / 3.0,
        (f.b * 0.3333 + g.b * 0.6667 + k.b) * 0.5);
    } else {
      glass = backdrop(toUv(base), 0.0);
    }
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5 && (uRadial.x > 0.0 || uRadial.y > 0.0)) {
` +
  // Radial bend, then frost: the old SVG card's rim.
  `    float ratio = radialRatio(dist);
    float sharpLod = max(uBlurShift, 0.0);
    if (uFrostBlur > 0.0 && dist < frostReach) {
      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) frost = mix(frostedRadial(local, dist, uFrostBlur * mix(1.0, uFrostEdge, pow(ratio, 1.3))), frost, deep);
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = uFrostMix < 1.0 ? mix(bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod), frost, uFrostMix) : frost;
    } else {
      glass = bent(uCenter + local, radialBend(local, dist), uDisp * 0.35, sharpLod);
    }
    if (uSaturation != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, uSaturation), 0.0);
  } else if (uTextured > 0.5) {
` +
  // Refraction: magnify the middle, bend inwards at the rim, split colours slightly.
  // A lens with square corners (uBand > 0) bends deeper than its corner radius. The
  // bend then follows a shape whose corners are at least that round: on the real
  // shape its direction would break along the diagonals. Mask and light keep the real shape.
  `    float bendEdge = edge;
    vec2 bendDir = dir;
    if (uBand > 0.0) {
      float fd = field(local);
      bendDir = normalize(vec2(field(local + vec2(e, 0.0)) - fd, field(local + vec2(0.0, e)) - fd) + 1e-6);
      bendEdge = 1.0 - smoothstep(0.0, uBand, -fd);
    }
    vec2 magnified = local / (uMag * h + 1.0);
    vec2 bend = -bendDir * refract * pow(bendEdge, bendCurve);
    float split = uDisp * 0.35 * (1.0 - own);
    float lod = max(mix(uBlurCenter, uBlurEdge, pow(bendEdge, 1.3)) + blurShift, 0.0);
    vec2 at = uCenter + magnified;
    if (frostBlur > 0.0 && dist < frostReach) {
` +
  // Frosted (inside the glass only: outside, nothing of it shows). The frost hides the
  // colour split, so one bent point is enough; uFrostMix lets the sharp bend show through.
  `      float deep = frostDeep(dist);
      vec3 frost = deep > 0.0 ? frostPicture() : vec3(0.0);
      if (deep < 1.0) frost = mix(frosted(at + bend, frostBlur * mix(1.0, uFrostEdge, pow(bendEdge, 1.3))), frost, deep);
      if (pre) {
        outColor = vec4(frost, 1.0);
        return;
      }
      glass = uFrostMix < 1.0 ? mix(bent(at, bend, split, lod), frost, uFrostMix) : frost;
    } else {
      glass = bent(at, bend, split, lod);
    }
` +
  // Vibrancy: what shows through, more (or less) saturated; a blob's own glass has its own.
  `    float vivid = mix(uSaturation, uBlobLook.w, own);
    if (vivid != 1.0) glass = max(mix(vec3(dot(glass, vec3(0.2126, 0.7152, 0.0722))), glass, vivid), 0.0);
  } else {
` +
  // Tinted glass: its own colour in the middle, thinning towards the rim.
  `    glass = mix(uSurface, uColor, 1.0 - edge * uEdgeClear);
  }

` +
  // (The frost's own pass ends here: where there is no frost, its picture is empty.)
  `  if (pre) {
    outColor = vec4(0.0);
    return;
  }

` +
  // Top reflection.
  `  float top = ((1.0 - smoothstep(-0.05, 0.75, ny)) * (1.0 - nx * 0.12) * uTopRefl * 0.6 + uTopBase) * lit;
  vec3 topDim = dim(1.0 - vec3(1.0, 1.0, 0.72) * top);
  glass *= topDim;
  vec3 seenThrough = glass;

` +
  // Frosted resting state: a still lens is the flat highlight colour.
  `  glass = mix(glass, mix(uColor, uBlobLook.rgb, own), frostCover * step(0.5, uTextured));
#ifdef FACE
  if (blends && uFaceAim < 0.0) glass = mix(glass, faceBody, faceShare);
#endif
` +
  // Melted into a neighbour (COHESION), the glass turns into that one's tint or colour across the
  // bridge. Clear glass beside tinted turns all the way by the line, for the tinted side cannot
  // draw what lies behind: that one keeps its own look, and the clear side meets it there.
  `  float mirrorShare = 1.0;
#ifdef NEAR
  if (uNearCount > 0.0) {
    vec3 sumLook = glass;
    float sumW = 1.0;
    float sumMirrors = 1.0;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      bool clearNear = uNearLook[i].y > 0.5;
      float t = clearNear == (uTextured > 0.5) ? nearT[i] : (clearNear ? 0.0 : min(1.0, 2.0 * nearT[i]));
      float w = t / max(1.0 - t, 1e-4);
      vec3 look = clearNear ? mix(seenThrough, uNearTint[i].rgb, uNearTint[i].a) : mix(uSurface, uNearTint[i].rgb, 1.0 - edge * uEdgeClear) * topDim;
      sumLook += w * look;
      sumW += w;
      sumMirrors += w * uNearMirror[i].w;
    }
    glass = sumLook / sumW;
` +
  // What it mirrors is shared the same way: towards tinted glass, which mirrors nothing, it fades
  // out. Each canvas mirrors its own picture of the surroundings, so the mirror fades out across
  // the bridge too, to nothing on the line: the middle of one body mirrors nothing anyway.
  `    mirrorShare = sumMirrors / sumW;
    for (int i = 0; i < 4; i++) {
      if (float(i) >= uNearCount) break;
      mirrorShare *= 1.0 - 4.0 * nearT[i] * (1.0 - nearT[i]);
    }
  }
#endif

` +
  // Inner shading: just inside the rim, a wide band on the left, a deep ring.
  `  float up = clamp(-dir.y, 0.0, 1.0);
  float right = clamp(dir.x, 0.0, 1.0);
  float left = clamp(-dir.x, 0.0, 1.0);
  float down = clamp(dir.y, 0.0, 1.0);
  float inner = uInner * lit;
  float innerBand = smoothstep(bevel * -0.19, bevel * -0.024, dist);
  glass *= dim(1.0 - innerBand * (up + left * 0.6 + right * 0.3 + down * 0.15) * inner * 2.2);
  float deepBand = smoothstep(bevel * -0.73, bevel * -0.13, dist);
  glass *= dim(1.0 - deepBand * left * inner * 2.0);
  float hx = (dist + bevel * 0.45) / (bevel * 0.26);
  float ring = exp(-hx * hx);
  glass *= dim(1.0 - ring * (right * 0.9 + up * 0.5 + left * 0.4 + down * 0.3) * inner * 1.5);

` +
  // Rim light + fresnel; leans a little towards the cursor when there is one.
  `  float fresnel = pow(clamp(1.0 - normal.z, 0.0, 1.0), 6.0);
  float rimW = max(uDevicePx * 1.1, scale) * uRimWidth;
  float rimLine = 1.0 - smoothstep(0.0, rimW * 1.6, abs(dist + rimW * 1.8));
  float fall = exp(-(ly / (30.0 * scale)) * (ly / (30.0 * scale)));
  float studio = right * right * fall * 0.9 + down * down * 0.2 + left * left * 0.55;
  float lightCos = dot(dir, lightDir);
  float facing = clamp(lightCos, 0.0, 1.0);
  float away = clamp(-lightCos, 0.0, 1.0);
  float aimed = facing * facing * 0.9 + away * away * 0.55;
  float lean = uLightMix * 0.4;
  float rimDir = mix(studio, aimed, lean);
  float front = mix(right, facing, lean);
  float back = mix(left, away, lean);
` +
  // What this point of the glass mirrors. The bevel is a curved mirror: its very edge looks far
  // out, the way the rim faces there, and the look shortens with depth, down to nothing at the
  // band's inner end (uMirror.z). So a neighbour's picture is squeezed into the rim, deepest
  // where it is nearest and thinner as the rim turns away from it: a crescent on a round glass,
  // on a pill a band that tapers round the ends. Each point gathers a soft patch of the
  // surroundings (uSoft wide) at three places along its look, so the picture has no hard edge.
  // What the glass lies on is gathered the same way on the rim's inner side, as far in as the
  // look goes out (no further than the glass's shorter half): the mirror shows what differs from
  // that, so a picture the glass lies on is not taken for a neighbour. It counts once it differs
  // from the page's surface by more than a neighbour's colour can reach in through those soft
  // patches (uUnder: from where, and where in full): on a plain page it is the surface itself.
  `  float into = clamp(-dist / mirrorShape.x, 0.0, 1.0);
  float look = mirrorShape.y * (1.0 - into);
  vec2 rimAt = uCenter + local - dir * dist;
  vec2 across = vec2(-dir.y, dir.x) * mirrorShape.z * 0.7;
  bool mirrors = uMirror.x + uMirror.y > 0.0 && into < 1.0;
  float inside = min(uHalf.x, uHalf.y);
  vec3 seen = vec3(0.0);
  vec3 under = mirrors ? vec3(0.0) : uSurface;
  for (int i = 0; i < 3; i++) {
    float ahead = look * (0.4 + 0.3 * float(i));
    vec2 at = rimAt + dir * ahead;
    seen += (around(at, mirrorShape.z) * 0.4 + around(at + across, mirrorShape.z) * 0.3 + around(at - across, mirrorShape.z) * 0.3) * uSeen[i];
    if (mirrors) {
      vec2 below = rimAt - dir * min(ahead, inside);
      under += (around(below, mirrorShape.z) * 0.4 + around(below + across, mirrorShape.z) * 0.3 + around(below - across, mirrorShape.z) * 0.3) * uSeen[i];
    }
  }
  vec3 lies = abs(under - uSurface);
  under = mix(uSurface, under, smoothstep(uUnder.x, uUnder.y, max(max(lies.r, lies.g), lies.b)));
` +
  // The light is white where it lands; the far side and the bottom are lit by what bounces back
  // from the surroundings, and take their colour (white from anything dark or grey).
  `  float seenMax = max(max(seen.r, seen.g), seen.b);
  vec3 bounce = mix(vec3(1.0), seen / max(seenMax, 1e-3), smoothstep(0.08, 0.5, seenMax) * uBounce.y);
  vec3 rimCol = mix(vec3(1.0), bounce, down * 0.6);
  rimCol = mix(rimCol, bounce * uBounce.x, back * 0.85);
  glass += rimCol * (rimLine * rimDir * uRim + fresnel * front * uFresnel * step(0.001, uRim)) * lit;

` +
  // Reflection: the rim mirrors what differs from what the glass lies on (the page's surface, or
  // the picture under it). A neighbour of another colour shows on the rim that faces it; a darker
  // one dims it a little. What lies under the glass itself shows through it and is mirrored
  // nowhere: the tint covers the glass to its edge.
  // (uMirror: on the line, in the band inside it, that band's depth, the dimming. uSeen.w: the gain.)
  // much: how far what is seen differs from what is under; hue: that difference at full strength.
  `  vec3 differs = (seen - under) * uSeen.w;
  float much = max(max(abs(differs.r), abs(differs.g)), abs(differs.b));
  vec3 hue = differs / max(much, 1e-4);
  much = min(much, 1.0);
` +
  // On the rim it is the rim light's own line, no thicker; the band begins inside that line.
  `  float band = pow(1.0 - into, uFall) * uMirror.y * smoothstep(0.0, rimW * 1.8, -dist);
  float mirror = min(lit * max(rimLine * uMirror.x, band), 1.0) * much * mirrorShare;
` +
  // What it lacks of the colour under the glass is taken out of the glass; then the glass is
  // lifted towards the neighbour's colour: dark glass mirrors it on any page.
  `  glass *= 1.0 - max(-hue, 0.0) * mirror * uMirror.w;
  glass += max(clamp(under + hue, 0.0, 1.0) - glass, 0.0) * mirror;

` +
  // Glow: light let in at one point, fading smoothly with distance. It brightens whatever glass
  // is near, evenly from the middle to the rim, a melted blob included (the halo is above),
  // unless the light is kept to the body (uGlowBlob: how much of it the blob takes).
  // Melted, the light of a press on a neighbour runs on into this side of the bridge.
  `  float glassL = max(dot(glass, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
  float glowHere = glowAt * mix(uGlowBlob, 1.0, lit);
  if (uNearCount > 0.0) glowHere = glowHere * ownLight + glowNear;
  glass *= pow(glassL, 1.0 / (1.0 + glowHere)) / glassL;

` +
  // Pointer light (LIGHT): white laid over the glass, strongest where the press landed and falling
  // off evenly to nothing at its radius. (uLight: its centre, its radius, how white.)
  `  float white = uLight.w > 0.0 ? uLight.w * max(1.0 - length(local - uLight.xy) / max(uLight.z, 1e-3), 0.0) : 0.0;
  if (uNearCount > 0.0) white = white * ownLight + lightNear;
  if (white > 0.0) glass = mix(glass, vec3(1.0), min(white, 1.0));

` +
  // Caustic: warm light gathering inside the bottom edge.
  `  glass += vec3(1.0, 0.92, 0.86) * smoothstep(0.72, 0.98, depth) * down * uCaustic * lit;

` +
  // Bordered body (outline buttons): a flat line just inside the edge.
  `  glass = mix(glass, lineColor, smoothstep(-lineWidth - aa, -lineWidth + aa, dist) * lineAlpha);
` +
  // An outline on the very edge, over that line: what is left of the line shows just inside it.
  `  if (uOutlineWidth > 0.0) glass = mix(glass, uOutline.rgb, smoothstep(-uOutlineWidth - aa, -uOutlineWidth + aa, dist) * uOutline.a);
` +
  // The light on a bezel's rim (Glisse's, as iOS draws it): a line brightest at the very edge
  // and gone 1.22px in, slightly bowed. A light from the upper left lights the left side and the
  // top, its echo the right side and the bottom; it fades out over the corners between and is a
  // little wider on the two it faces.
  `  if (uBezelShine > 0.0) {
    float toLight = abs(dir.x + dir.y);
    float along = max(-dist, 0.0) / (1.22 * uCssPx * sqrt(max(1.0, toLight)));
    if (along < 1.0) glass = mix(glass, vec3(1.0), uBezelShine * pow(min(1.0, toLight), 1.5) * (1.0 - pow(along, 1.5)));
  }
` +
  // ...and the line of a blob with its own glass, in its own shade.
  `  glass = mix(glass, vec3(uBlobLine.w), smoothstep(-uBlobLine.x - aa, -uBlobLine.x + aa, dist) * uBlobLine.y * own);
#ifdef FACE
  if (frameHere > 0.0 && dist > -18.0 * uCssPx) {
    float px = uDevicePx / uCssPx;
    float d = dist / uCssPx;
    vec3 framed = faceFinish(clamp(glass, 0.0, 1.0), frameOut, d, px, uFrame.xy, 0.0);
` +
  // Colour brighter than what is under the rim spills onto it, as on the Card. (It is read from
  // the glass's own picture of the page, so from no further off than that has room for.)
  `    if (d > -12.0) {
      float wash = 1.0 + min(d, 0.0) / 12.0;
      vec2 edge = uCenter + local - frameOut * dist;
      vec2 ray = frameOut * 24.0 * uCssPx;
      float lod = log2(max(12.0 * uCssPx * uUnit, 1.0));
      vec3 nearby = 0.4 * backdrop(toUv(edge + ray * 0.33), lod) + 0.35 * backdrop(toUv(edge + ray * 0.66), lod) + 0.25 * backdrop(toUv(edge + ray), lod);
      vec3 delta = max(nearby - backdrop(toUv(edge), lod), vec3(0.0));
      float peak = max(max(delta.r, delta.g), delta.b);
      float hue = max(max(nearby.r, nearby.g), nearby.b) - min(min(nearby.r, nearby.g), nearby.b);
      if (peak > 0.0 && hue > 0.008) {
        float bevel = faceLine(-d, 1.2, px) / max(faceCover(d, px), 1e-4);
        framed += (1.0 - framed) * delta * inversesqrt(0.05 + peak) * smoothstep(0.008, 0.075, hue) * (0.3 * wash * wash + 0.76 * bevel);
      }
    }
    glass = mix(glass, framed, frameHere);
  }
  if (blends && uFaceAim >= 0.0) glass = mix(glass, faceBody, faceShare);
#endif
  vec4 col = mix(outsideCol, vec4(clamp(glass, 0.0, 1.0), 1.0), mask * cover);
` +
  // Front layer (selected labels) sits on the frosted pill and fades as the lens clears.
  `  vec4 fg = texture(uFront, (gl_FragCoord.xy - uAt) / uSize) * mask * cover * uFrost * step(0.5, uTextured);
  outColor = fg + col * (1.0 - fg.a);
#endif
}
`

function createEngine(): GlassEngine | null {
  const glCanvas = document.createElement('canvas')
  const gl = glCanvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false })
  if (!gl) return null
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)
    if (!s) return null
    gl.shaderSource(s, src)
    gl.compileShader(s)
    return s
  }
  // Asked for before anything is compiled: only then does a browser say when a program is ready
  // without waiting for it (and Safari compile beside the page at all).
  const beside = gl.getExtension('KHR_parallel_shader_compile')
  const vs = compile(gl.VERTEX_SHADER, VERTEX)
  if (!vs) return null
  // The one triangle every program draws is read from the same place (bound by name as each is linked).
  const attr = 0
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(attr)
  gl.vertexAttribPointer(attr, 2, gl.FLOAT, false, 0, 0)

  // Shared canvases for textured lenses: what lies beneath, and what rides on top.
  // Each view keeps its own pair of textures, so a frame that only moves the light re-uses them.
  const layer = () => {
    const canvas = document.createElement('canvas')
    return { canvas, ctx: canvas.getContext('2d') }
  }
  const filters = (mipmapped: boolean) => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
  }
  const texture = (mipmapped: boolean) => {
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    filters(mipmapped)
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D)
    return tex
  }
  /** A picture on the GPU, and the size its storage was made for (0 = none yet). */
  type Picture = { tex: WebGLTexture | null; w: number; h: number }
  /** A part of a picture, in its px, the top row first. */
  type Part = { x: number; y: number; w: number; h: number }
  /** The part to upload, copied out of its canvas pixel for pixel (see `upload`). Glass with a face reads further than clear glass, and has its own: from the same one, which only grows, clear glass would upload as much. */
  const strips = { clear: layer(), face: layer() }
  /** Binds a picture on the texture unit that is active, with storage for this size: true when that storage is new (and empty). */
  const room = (to: Picture, w: number, h: number, mipmapped: boolean) => {
    if (to.tex && to.w === w && to.h === h) {
      gl.bindTexture(gl.TEXTURE_2D, to.tex)
      return false
    }
    if (to.tex) gl.deleteTexture(to.tex)
    to.tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, to.tex)
    filters(mipmapped)
    gl.texStorage2D(gl.TEXTURE_2D, mipmapped ? Math.floor(Math.log2(Math.max(w, h))) + 1 : 1, gl.RGBA8, w, h)
    to.w = w
    to.h = h
    return true
  }
  /**
   * Puts a canvas into a picture, on the texture unit that is active. Its storage is made once
   * for a size (with every mip level, where the picture is seen blurred) and a canvas of that size
   * is then written into it in place: asking for a new image on every upload makes the GPU give
   * the texture new storage each time.
   * `levels`: the mip levels are filled too (left out where nothing reads them, see `sharp`).
   * With `part`, only that part of the canvas is written, once the storage is there: the part it
   * wrote is returned, null for all of it. (The part is copied into a canvas of its own size and
   * that one is uploaded: browsers do not agree on which part of a canvas a sub-rectangle upload
   * takes once it is flipped, as these are.)
   */
  const upload = (to: Picture, from: HTMLCanvasElement, mipmapped: boolean, part?: Part | null, levels = mipmapped, strip = strips.clear): Part | null => {
    const w = from.width
    const h = from.height
    if (room(to, w, h, mipmapped)) part = null
    if (part && strip.ctx) {
      // The canvas it is copied into only grows (a canvas given a new size is made anew): a part
      // smaller than it is widened to its size, more of the picture and never less.
      const sw = Math.min(w, Math.max(strip.canvas.width, part.w))
      const sh = Math.min(h, Math.max(strip.canvas.height, part.h))
      if (strip.canvas.width !== sw || strip.canvas.height !== sh) {
        strip.canvas.width = sw
        strip.canvas.height = sh
      }
      part = { x: Math.min(part.x, w - sw), y: Math.min(part.y, h - sh), w: sw, h: sh }
      const c = strip.ctx
      c.globalCompositeOperation = 'copy'
      c.imageSmoothingEnabled = false
      c.drawImage(from, part.x, part.y, part.w, part.h, 0, 0, part.w, part.h)
      // Flipped, the part's bottom row lands as many rows up as there are beneath it.
      gl.texSubImage2D(gl.TEXTURE_2D, 0, part.x, h - part.y - part.h, gl.RGBA, gl.UNSIGNED_BYTE, strip.canvas)
    } else {
      part = null
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, from)
    }
    if (levels) gl.generateMipmap(gl.TEXTURE_2D)
    return part ?? null
  }
  const back = layer()
  const front = layer()
  if (!back.ctx || !front.ctx) return null
  // The pair is kept per size, for the sizes last drawn: one pair sized to every view in turn was
  // given a new backing store for each of them, on every frame. The front canvas is made when a
  // painter first asks for one.
  type Layer = ReturnType<typeof layer>
  /** `of`: the size of the glass's canvas they were made for. */
  type Layers = { back: Layer; front: Layer | null; used: number; of: string }
  const LAYER_SIZES = 12
  const layersOf = new Map<string, Layers>()
  let layerUse = 0
  const sized = (w: number, h: number) => {
    const l = layer()
    l.canvas.width = w
    l.canvas.height = h
    return l
  }
  const layersFor = (w: number, h: number, fw: number, fh: number, of: string) => {
    const key = `${w}x${h}|${fw}x${fh}`
    let l = layersOf.get(key)
    if (!l) {
      if (layersOf.size >= LAYER_SIZES) {
        // The size drawn longest ago gives its canvases back.
        let oldest = ''
        let least = Infinity
        for (const [k, o] of layersOf) if (o.used < least) [oldest, least] = [k, o.used]
        const gone = layersOf.get(oldest)
        for (const o of gone ? [gone.back, gone.front] : []) if (o) o.canvas.width = o.canvas.height = 0
        layersOf.delete(oldest)
      }
      layersOf.set(key, (l = { back: sized(w, h), front: null, used: 0, of }))
    }
    if (fw && !l.front) l.front = sized(fw, fh)
    l.used = ++layerUse
    return l
  }
  /**
   * Glass frosted all over shows nothing of the page sharper than its frost: every reading of the
   * page is at mip level log2(0.8 × the frost's softness in device px) − 0.5 or above (frosted in
   * FRAGMENT). The levels beneath that are never read. So the page is painted that many halvings
   * smaller to begin with, `most` at most, and the shader reads it that many levels lower
   * (uBackSkip): a quarter or a sixteenth of the pixels to paint, upload and build mipmaps from,
   * on every frame of live glass. Glass that shows the page sharp anywhere (no frost, a frost
   * mixed with the sharp bend, a blob with a glass of its own) keeps the full picture.
   */
  const BACK_SKIP = { most: 2 }
  const backSkipOf = (m: GlassLens, dpr: number) => {
    const r = m.refraction
    if (!r || m.blob?.material || clamp(r.blurMix ?? 1) < 1) return 0
    const soft = Math.max(0, r.blur ?? 0) * Math.min(1, Math.max(0.05, m.tune?.frostEdge ?? 1)) * dpr
    return soft > 0 ? clamp(Math.floor(Math.log2(soft * 0.8) - 0.5), 0, BACK_SKIP.most) : 0
  }
  /**
   * Glass that shows the page as sharp as it is everywhere never reads a mip level of its picture:
   * the lens of a tab bar, and clear glass whose blur stays under a texel of it (`lod` in FRAGMENT),
   * unless it melts into other glass (it goes over to that one's scale there).
   */
  const sharp = (m: GlassLens, dpr: number, melted: number) => {
    const r = m.refraction!
    if (r.tab) return true
    if (melted || m.face || m.frame || (r.blur ?? 0) > 0) return false
    if (m.blob || (m.droplet?.r ?? 0) > 0 || m.droplets?.length || (r.radial ?? 0) > 0 || (r.bezel?.depth ?? 0) > 0) return false
    return Math.max(r.blurCenter, r.blurEdge) + Math.log2(Math.max((m.unit * dpr) / 2.27, 1e-3)) < -0.01
  }
  /** `held`: what of the page's picture its texture holds (refraction.part), null = all of it. `levels`: its mip levels hold it too. */
  type Painted = { back: Picture; front: Picture; w: number; h: number; skip: number; at: number; held: Part | null; levels: boolean; near: number }
  const painted = new Map<GlassView, Painted>()
  // A third, small one for what surrounds a lens (its reflection), and each view's own texture of it:
  // where the picture was taken (the canvas's box then, CSS px) and how far past it it reaches.
  let around = layer()
  if (!around.ctx) return null
  /**
   * `busy`: a picture is due (or was taken) while something on the page moved or was lit: it is taken once all is still.
   * `pic` is the picture the glass reads. While the rim goes over to a new one (MIRROR.fade) it is
   * two pictures mixed: `was`, what it held when that began, and `next`, the new one. `since`:
   * when it began (0 = it is not under way), `over`: how long it takes (ms), `even`: at an even
   * pace (`live` glass, whose pictures follow one another) and not as a breath, `dx`, `dy`:
   * where `was` lies from the new picture, in its widths and heights. `glance`: the last picture
   * taken, very small, to tell whether the next one shows anything new.
   */
  type Mirrored = {
    pic: Picture
    was: Picture
    next: Picture
    since: number
    over: number
    even: boolean
    dx: number
    dy: number
    glance: Uint8ClampedArray | null
    w: number
    h: number
    at: number
    left: number
    top: number
    reach: number
    due: boolean
    timer: number
    busy: boolean
  }
  /** The pictures of the surroundings taken on this frame. */
  const pictured: Mirrored[] = []
  const mirrored = new Map<GlassView, Mirrored>()
  /** Texels per CSS px of that picture: it is only ever seen blurred. */
  const AROUND_SCALE = 0.5
  /** The views whose picture of the surroundings is going over to a new one: each is drawn on every frame until it has. */
  const turning = new Set<GlassView>()
  /**
   * A picture at a glance: a quarter of its size each way, which is still finer than the glass
   * ever sees it (the rim reads it blurred over its reach). Two pictures alike at a glance, to
   * within `GLANCE_APART` levels of 255, show the same on the rim: the new one starts no fade.
   * The canvas only grows, and is read on the CPU (it is never drawn on the GPU).
   */
  const GLANCE = 0.25
  const GLANCE_APART = 2
  let glance = document.createElement('canvas')
  let glanceCtx = glance.getContext('2d', { willReadFrequently: true })
  const glanceOf = (from: HTMLCanvasElement) => {
    if (!glanceCtx) return null
    const w = Math.max(1, Math.round(from.width * GLANCE))
    const h = Math.max(1, Math.round(from.height * GLANCE))
    if (glance.width < w || glance.height < h) {
      glance.width = Math.max(glance.width, w)
      glance.height = Math.max(glance.height, h)
    }
    glanceCtx.globalCompositeOperation = 'copy'
    glanceCtx.imageSmoothingQuality = 'high'
    // ('copy' clears the whole canvas first: what is read is this picture alone.)
    glanceCtx.drawImage(from, 0, 0, from.width, from.height, 0, 0, w, h)
    return glanceCtx.getImageData(0, 0, w, h).data
  }
  const unlike = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
    if (a.length !== b.length) return true
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > GLANCE_APART) return true
    return false
  }
  /**
   * What mixes two pictures of the surroundings into a third (MIX), made when glass first takes
   * such a picture: a program of a few lines and the framebuffer it draws through. null = it could not be
   * made, and a new picture takes the old one's place at once, as it did.
   */
  let mixer: { program: WebGLProgram; at: WebGLUniformLocation | null; fbo: WebGLFramebuffer; sure: boolean } | null | undefined
  const mixerOf = () => {
    if (mixer !== undefined) return mixer
    mixer = null
    const shader = compile(gl.FRAGMENT_SHADER, MIX)
    const mixing = gl.createProgram()
    const fbo = gl.createFramebuffer()
    if (!shader || !mixing || !fbo) return null
    gl.attachShader(mixing, vs)
    gl.attachShader(mixing, shader)
    gl.bindAttribLocation(mixing, attr, 'a')
    gl.linkProgram(mixing)
    return (mixer = { program: mixing, at: null, fbo, sure: false })
  }
  /**
   * Has it draw its first texel, once: whether it linked and can draw into a picture are questions
   * whose answers wait for the GPU, and a program's first draw takes some GPUs ten ms. Asked while
   * the page is calm (`follow`), at the first mix at the latest. False: there is none.
   */
  const mixes = () => {
    const m = mixerOf()
    if (!m || m.sure) return !!m
    if (gl.getProgramParameter(m.program, gl.LINK_STATUS)) {
      gl.useProgram(m.program)
      gl.uniform1i(gl.getUniformLocation(m.program, 'uWas'), 4)
      gl.uniform1i(gl.getUniformLocation(m.program, 'uNext'), 5)
      m.at = gl.getUniformLocation(m.program, 'uMix')
      const one: Picture = { tex: null, w: 0, h: 0 }
      gl.activeTexture(gl.TEXTURE5)
      room(one, 1, 1, false)
      gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, one.tex, 0)
      m.sure = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
      for (const unit of [gl.TEXTURE4, gl.TEXTURE5]) {
        gl.activeTexture(unit)
        gl.bindTexture(gl.TEXTURE_2D, blank.front)
      }
      if (m.sure) {
        gl.viewport(0, 0, 1, 1)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
      gl.deleteTexture(one.tex)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.useProgram(drawing?.program ?? null)
    }
    if (!m.sure) mixer = null
    return m.sure
  }
  /** A fade that has run its time: the new picture is the one the glass reads. */
  const settle = (a: Mirrored) => {
    ;[a.pic, a.next] = [a.next, a.pic]
    a.since = 0
  }
  /**
   * Draws the picture the glass reads as its two mixed, `share` of the new one in it, and leaves
   * it bound on the texture unit of the surroundings. The pictures are a few thousand texels:
   * this is the whole cost of a frame of the fade, whatever the size of the glass.
   */
  const mix = (a: Mirrored, share: number) => {
    if (!mixes()) return settle(a)
    const m = mixer!
    gl.activeTexture(gl.TEXTURE4)
    gl.bindTexture(gl.TEXTURE_2D, a.was.tex)
    gl.activeTexture(gl.TEXTURE5)
    gl.bindTexture(gl.TEXTURE_2D, a.next.tex)
    gl.activeTexture(gl.TEXTURE2)
    room(a.pic, a.w, a.h, true)
    gl.bindFramebuffer(gl.FRAMEBUFFER, m.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, a.pic.tex, 0)
    gl.viewport(0, 0, a.w, a.h)
    gl.useProgram(m.program)
    gl.uniform4f(m.at, a.dx, a.dy, share, 0)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.useProgram(drawing?.program ?? null)
    gl.generateMipmap(gl.TEXTURE_2D)
  }
  /** It is taken again this often, at most (ms). */
  const AROUND_EVERY = 400
  /**
   * While something on the page moves or is lit, a picture already taken is kept, at most this long
   * (ms), and taken again once all is still: taken half way, it would keep a neighbour lit by a
   * press after its light has gone (until something took it again). `live` glass does not wait.
   */
  const AROUND_WAIT = 2000
  /** Something on the page moved or was lit on the last frame, or so far on this one. */
  let busy = false
  let ranLast = false
  // What a lens without layers samples (and ignores): a texture unit is never left empty.
  const blank = { back: texture(true), front: texture(false) }
  // (The front layer, the surroundings and the frost's picture each have a unit of their own, never left empty either.)
  for (const unit of [gl.TEXTURE1, gl.TEXTURE2, gl.TEXTURE3]) {
    gl.activeTexture(unit)
    gl.bindTexture(gl.TEXTURE_2D, blank.front)
  }
  // (And so has the frost that is kept, which is another kind of texture: KEEP.)
  const noFrost = gl.createTexture()
  gl.activeTexture(gl.TEXTURE6)
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, noFrost)
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 3)
  gl.activeTexture(gl.TEXTURE0)
  /** The page behind a still lens is read again this often while only the light moves (ms). */
  const REPAINT_EVERY = 120
  /**
   * While only the light moves, that is for what the pointer changes on the page (a hover under it,
   * and the hover it leaves behind): glass the pointer is not near reads nothing new, so it keeps the
   * picture it has. Near is within this much of the glass's canvas (CSS px), or there this recently
   * (ms: a hover's way out, once the pointer has gone).
   */
  const POINTER_NEAR = { reach: 48, after: 600 }
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  /**
   * The frost's own pass. Frost is 32 readings of the page for every pixel of the glass, most of
   * what the GPU does for a frosted card. From `area` device px of glass up, and where the frost
   * is at least `sigma` device px soft, it is first worked out into a picture a fraction of the
   * size: one texel for every (its softness ÷ `texel`) px each way, `most` at most, since a frost
   * that soft has nothing finer to show. The glass then reads that picture, except along its rim
   * (frostDeep in FRAGMENT). Smaller glass gains nothing from a second pass and keeps the one.
   * Measured on the same cards drawn both ways, the two pictures differ by 5 levels in 255 at
   * most, and by more than 1 on fewer than one pixel in a thousand. A blob with a glass of its own (a surface that opens)
   * frosts by a different amount at every point, and keeps the one pass too.
   */
  const FROST_PASS = { area: 150_000, sigma: 5, texel: 2.5, most: 3 }
  const frostPic = { tex: null as WebGLTexture | null, fbo: null as WebGLFramebuffer | null, w: 0, h: 0, broken: false }
  /** Makes room in the frost's picture for w × h texels (it only grows). False where this GPU cannot draw into it. */
  const frostRoom = (w: number, h: number) => {
    if (frostPic.broken) return false
    if (frostPic.tex && frostPic.w >= w && frostPic.h >= h) return true
    const tw = Math.max(frostPic.w, w)
    const th = Math.max(frostPic.h, h)
    if (frostPic.tex) gl.deleteTexture(frostPic.tex)
    frostPic.tex = gl.createTexture()
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, frostPic.tex)
    filters(false)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw, th)
    const first = !frostPic.fbo
    frostPic.fbo ??= gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, frostPic.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, frostPic.tex, 0)
    // Asked once, and not for each size the picture grows to (a surface that opens grows it on every frame): the answer waits for the GPU.
    if (first) frostPic.broken = gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    frostPic.w = tw
    frostPic.h = th
    return !frostPic.broken
  }
  /**
   * The parts of FRAGMENT that only some glass needs, each the #define it is compiled with. A part
   * that is left out costs nothing: no pixel pays for droplets, a second box or neighbours its
   * glass has not got, and the program compiles in a fraction of the time. What it draws is the same.
   * So a frame is drawn with a program that has the parts it needs and, once that one is there, no others.
   */
  const PARTS: Record<GlassPart, number> = { face: 1, tab: 2, frame: 4, bend: 8, pass: 16, drops: 32, blob: 64, near: 128, lit: 256 }
  const DEFINES = ['FACE', 'TAB', 'FRAME', 'BEND', 'PASS', 'DROPS', 'BLOB', 'NEAR', 'LIT']
  const EVERY = 511
  /** What only glass with a face (or a frame, or a tab bar's lens) has. Such glass and the kit's own never share a program: the code of a face, even unused, rounds a pixel in 40,000 of the kit's own glass another way. */
  const FACED = PARTS.face | PARTS.tab | PARTS.frame
  /**
   * What a need takes with it: a frame and a tab bar's lens are drawn by the code of a face, the kit's
   * own light makes all of the glass that has none and lies under a frame, and glass that bends is
   * rounded as it was only beside the code of the frost's own pass. (Where a program cannot compile
   * beside the page, every one made holds it up: there are two, with a face and without, and both have every part.)
   */
  const whole = (need: number) => (!beside ? (need & FACED ? EVERY : EVERY & ~FACED) : need | (need & FACED ? PARTS.face : PARTS.lit) | (need & PARTS.frame ? PARTS.lit : 0) | (need & PARTS.bend ? PARTS.pass : 0))
  /** The parts a pixel pays for even where they do nothing (the shape is worked out many times over): the others cost only their compiling. */
  const DEAR = PARTS.drops | PARTS.blob | PARTS.near
  /** A program in use, and what is kept of it: where its uniforms are and what they hold. `reads`: it is set to read a frost that was kept (KEEP). `warm`: it has drawn. */
  type Drawing = { program: WebGLProgram; at: Map<string, WebGLUniformLocation | null>; held: Map<string, [number, number, number, number]>; frostPassAt: WebGLUniformLocation | null; frostPassHeld: number; keptAt: WebGLUniformLocation | null; reads: boolean; origin: WebGLUniformLocation | null; warm: boolean }
  /** A program that has been started: `ready` once it has linked and been put in use, null if it could not be. `sync`: the GPU has its first draw behind it once this is signalled. */
  type Program = { parts: number; started: WebGLProgram; shader: WebGLShader; ready?: Drawing | null; sync?: WebGLSync | null }
  const programs = new Map<number, Program>()
  /** What each need is drawn with; asked anew when another program is ready. */
  const chosen = new Map<number, Drawing>()
  /** The program in use. */
  let drawing: Drawing | null = null
  const count = (bits: number) => {
    let n = 0
    for (; bits; bits &= bits - 1) n++
    return n
  }
  /** Compiles and links a program, unless it has been already. Nothing waits for it here. */
  const start = (parts: number) => {
    const known = programs.get(parts)
    if (known) return known
    const shader = compile(gl.FRAGMENT_SHADER, FRAGMENT.replace('\n', `\n${DEFINES.map((name, i) => (parts & (1 << i) ? `#define ${name}\n` : '')).join('')}`))
    const started = gl.createProgram()
    if (!shader || !started) return undefined
    gl.attachShader(started, vs)
    gl.attachShader(started, shader)
    gl.bindAttribLocation(started, attr, 'a')
    gl.linkProgram(started)
    const p: Program = { parts, started, shader }
    programs.set(parts, p)
    return p
  }
  /** It has finished compiling, or the browser cannot say so without waiting for it. */
  const compiled = (program: WebGLProgram) => !beside || !!gl.getProgramParameter(program, beside.COMPLETION_STATUS_KHR)
  const finished = (p: Program) => p.ready !== undefined || compiled(p.started)
  /** Puts a program that was started in use, and tells it once which texture unit holds what. Waits for it where it is still compiling. */
  const take = (p: Program) => {
    if (p.ready !== undefined) return p.ready
    // A shader's own status is asked for only when linking fails: every such question waits for
    // the GPU, and a program that linked has answered it.
    if (!gl.getProgramParameter(p.started, gl.LINK_STATUS)) {
      if (!gl.isContextLost()) console.warn('[liquid-glass] shader failed to compile', [vs, p.shader].map((it) => gl.getShaderInfoLog(it)).join(' '))
      return (p.ready = null)
    }
    chosen.clear()
    const of = p.started
    gl.useProgram(of)
    gl.uniform1i(gl.getUniformLocation(of, 'uBack'), 0)
    gl.uniform1i(gl.getUniformLocation(of, 'uFront'), 1)
    gl.uniform1i(gl.getUniformLocation(of, 'uAround'), 2)
    gl.uniform1i(gl.getUniformLocation(of, 'uFrostPic'), 3)
    gl.uniform1i(gl.getUniformLocation(of, 'uKeptPic'), 6)
    return (drawing = p.ready = { program: of, at: new Map(), held: new Map(), frostPassAt: gl.getUniformLocation(of, 'uFrostPass'), frostPassHeld: 0, keptAt: gl.getUniformLocation(of, 'uKept'), reads: false, origin: gl.getUniformLocation(of, 'uAt'), warm: false })
  }
  /** Of the programs with all these parts (and a face, or none, as they have) that pass, the one with the fewest dear ones besides, then with the fewest. */
  const lightest = (need: number, passes: (p: Program) => boolean) => {
    let best: Program | undefined
    let least = Infinity
    for (const p of programs.values()) {
      if ((p.parts & need) !== need || (p.parts ^ need) & PARTS.face || !passes(p)) continue
      const over = 16 * count(p.parts & ~need & DEAR) + count(p.parts & ~need)
      if (over < least) [best, least] = [p, over]
    }
    return best
  }
  /** It has drawn, and the GPU has that behind it (or it can never be used). The answer changes between frames only. */
  const warmed = (p: Program) => {
    if (p.sync && gl.getSyncParameter(p.sync, gl.SYNC_STATUS) === gl.SIGNALED) {
      gl.deleteSync(p.sync)
      p.sync = null
      chosen.clear()
    }
    return p.ready === null || (!!p.ready?.warm && !p.sync)
  }
  /**
   * What a frame that needs these parts is drawn with: its own program, or until that one is ready
   * the lightest that has its parts among others. Where none is, the frame waits, for one that is
   * on its way or for its own. Null: none can be made.
   */
  const pick = (need: number): Drawing | null => {
    const known = chosen.get(need)
    if (known) return known
    // (One that has never drawn holds the page up when it first does: see `warm`.)
    let p = lightest(need, (it) => !!it.ready && warmed(it)) ?? lightest(need, (it) => !!it.ready)
    while (!p?.ready) {
      // (One that has finished compiling goes first: the page would stand still for a lighter one that has not.)
      p = lightest(need, (it) => it.ready === undefined && compiled(it.started)) ?? lightest(need, (it) => it.ready === undefined) ?? (programs.has(need) ? undefined : start(need))
      if (!p) break
      take(p)
    }
    // (A face that cannot be made leaves the kit's own glass.)
    const drawn = p?.ready ?? (need & FACED ? pick(whole(need & ~FACED)) : null)
    if (drawn) {
      chosen.set(need, drawn)
      // Nobody asked for it ahead (a page that went dark): what stands in for it does so until its own is there.
      if (beside) announce(need)
    }
    return drawn
  }
  const use = (it: Drawing) => {
    if (drawing === it) return
    drawing = it
    gl.useProgram(it.program)
  }
  /** How many device px a texel of this lens's frost covers, worked out in a pass of its own (FROST_PASS); 0: it has none. */
  const passOf = (m: GlassLens, dpr: number) => {
    const r = m.refraction
    const sigma = r && !m.blob?.material ? Math.max(0, r.blur ?? 0) * Math.min(1, Math.max(0.05, m.tune?.frostEdge ?? 1)) * dpr : 0
    const texel = sigma >= FROST_PASS.sigma && 4 * m.hx * m.hy * dpr * dpr >= FROST_PASS.area ? Math.min(FROST_PASS.most, Math.floor(sigma / FROST_PASS.texel)) : 0
    return texel >= 2 ? texel : 0
  }
  /** The parts a frame of this lens needs. */
  const needOf = (m: GlassLens, melted: boolean, passes: boolean) => {
    const r = m.refraction
    let need = 0
    if (m.face) need |= PARTS.face
    if (r?.tab) need |= PARTS.tab
    if (m.frame) need |= PARTS.frame
    // (A whole face bends what it shows itself.)
    const bezel = m.face?.bezel ?? 0
    const faced = bezel > 0 && (m.face?.share ?? 1) >= 1
    // The kit's own light, unless the face is all there is to the glass.
    if (!(faced && m.face?.kitLight === undefined) && !(bezel > 0 && (r?.tab?.lift ?? 0) > 0)) need |= PARTS.lit
    if (!faced && ((r?.radial ?? 0) > 0 || (r?.bezel?.depth ?? 0) > 0)) need |= PARTS.bend
    if (passes) need |= PARTS.pass
    if ((m.droplet?.r ?? 0) > 0 || m.droplets?.length) need |= PARTS.drops
    if (m.blob) need |= PARTS.blob
    if (melted) need |= PARTS.near
    return whole(need)
  }
  // Programs are started ahead of the frames that need them (`prepare`). What the glass on the page
  // needs, said by its components as they come in, is started at once and as one program (or two,
  // where some of it has a face and some has not): the first frame needs all of it, and one program
  // with the parts of two compiles sooner than the two. What comes later (a surface that opens, a
  // droplet) is started all at once as soon as that glass has been drawn, and each of those programs
  // is made to draw before it is needed (`warm`). Last of all, where the browser compiles beside the
  // page, follow the ones with every part: glass nobody announced (the next page of an app, a page
  // that goes dark) is drawn with those at once, until its own is there.
  const LAST = [EVERY, EVERY & ~FACED]
  const asked = new Set<number>()
  let asking = false
  const following: number[] = []
  const FOLLOW = { wait: 100, calm: 1000, most: 4000, last: 2000, tries: 30, load: 3000 }
  /** The timer that waits (0: none does), and whether it only waits for the page to be calm (LAST). */
  let pumping = 0
  let slow = false
  /** A program with all these parts is there or on its way, and none dearer than need be. */
  const covered = (need: number) => !!lightest(need, (p) => p.ready !== null && !(p.parts & ~need & DEAR))
  /**
   * Some GPUs (Metal's) put off part of a program's compiling until it first draws: a fifth of a
   * second and more, in which nothing on the page is painted, and the page itself stands still at
   * the next thing that needs an answer from the GPU (a canvas given a new size is one). So a
   * program first draws a single pixel, and glass that waits for it goes on waiting until the GPU
   * says that this is done. One made ahead of its glass does so as the page comes in (`load`, ms
   * from the first of them on, until the page is touched, and not while it is scrolled or glass
   * moves), or later while nobody is touching or scrolling the page (`calm`, ms) and nothing moves
   * on it (or has gone on moving for `most`). Those that nobody asked for (LAST) only do so once
   * nothing moves at all: as soon as the page has been left alone for that long, and where it moves
   * by itself it is looked at `tries` times, `last` ms apart. Where that moment never comes, they
   * first draw on the frame that needs them.
   */
  const warm = (p: Program) => {
    const it = take(p)
    if (!it) return
    use(it)
    for (const unit of [gl.TEXTURE2, gl.TEXTURE1, gl.TEXTURE0]) {
      gl.activeTexture(unit)
      gl.bindTexture(gl.TEXTURE_2D, blank.front)
    }
    gl.viewport(0, 0, 1, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    p.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
    gl.flush()
    it.warm = true
    chosen.clear()
  }
  /** When the page was last touched or scrolled, and when a mouse last moved over it (listened for only while there is something to make ahead). */
  let stirred = 0
  let hovered = 0
  const stir = (e: Event) => {
    const { pointerType, buttons } = e as PointerEvent
    if (e.type === 'pointermove' && pointerType === 'mouse' && !buttons) hovered = performance.now()
    else stirred = performance.now()
  }
  const STIRS = ['pointermove', 'pointerdown', 'touchmove', 'wheel', 'scroll', 'keydown']
  const listen = (on: boolean) => {
    for (const type of STIRS) if (on) window.addEventListener(type, stir, { passive: true, capture: true })
    else window.removeEventListener(type, stir, { capture: true })
  }
  const lasts = (p: Program) => LAST.includes(p.parts)
  let tries = 0
  const toWarm = () => {
    const cold = [...programs.values()].filter((p) => p.sync || (p.ready !== null && !p.ready?.warm && (tries < FOLLOW.tries || !lasts(p))))
    return cold.find((p) => p.sync) ?? cold.find((p) => !lasts(p) && finished(p)) ?? cold.find((p) => !lasts(p)) ?? cold[0]
  }
  const toStart = () => (beside ? LAST.filter((it) => !programs.has(it)) : [])
  /** Glass in sight still waits for a program of its own: nothing else is made until it has been drawn. (`held`: it did on the last frame.) */
  const holding = () => [...early.keys()].some((v) => v.visible)
  let held = false
  /** Something on the page moves by itself (CSS, Web Animations). */
  const animated = () => !!document.getAnimations?.().some((a) => a.playState === 'running' && a.playbackRate !== 0)
  /** The program to be warmed next, and since when it could have been; when the first of all could have been. */
  let next: Program | undefined
  let since = 0
  let first = 0
  let listening = false
  const follow = () => {
    if (dead || holding()) return
    if (pumping) {
      if (!slow || !following.length) return
      // (Something has been announced: it does not wait until the page is looked at again.)
      clearTimeout(pumping)
    }
    pumping = 0
    const p = toWarm()
    if (p !== next) [next, since] = [p, performance.now()]
    if (listening !== !!p) listen((listening = !!p))
    if (!p && !following.length && !toStart().length) return
    const go = () => {
      pumping = 0
      if (dead) return listen(false)
      // (Glass that has come into sight since goes first: it calls again once it has been let go, see `waits`.)
      if (holding()) return
      // (Nobody looks at the page: no glass is drawn on it either.)
      if (document.hidden) return document.addEventListener('visibilitychange', follow, { once: true })
      if (mixer && !mixer.sure && compiled(mixer.program)) mixes()
      const last = toStart()
      if (following.length) {
        for (const need of following.splice(0)) if (!covered(need)) start(need)
        gl.flush()
      } else if (last.length && [...programs.values()].every(finished)) {
        // Both at once, and before the others are warmed: until they have compiled, glass nobody announced waits for its own.
        last.forEach(start)
        gl.flush()
      } else {
        const now = performance.now()
        const p = toWarm()
        if (p?.sync) warmed(p)
        else if (p && finished(p)) {
          first ||= now
          // (A mouse on its way over a page where nothing moves is no reason to wait for those that were asked for.)
          const still = now - (lasts(p) ? Math.max(stirred, hovered) : stirred) > FOLLOW.calm
          const calm = still && now - since > FOLLOW.calm && !raf && !animated()
          if (calm) warm(p)
          else if (lasts(p)) tries += still ? 1 : 0
          else if ((still && now - since > FOLLOW.most) || (!touched() && now - first < FOLLOW.load && !raf && now - stirred > FOLLOW.wait)) warm(p)
        }
      }
      follow()
    }
    slow = !following.length && !!p && lasts(p) && !p.sync && finished(p)
    const calm = FOLLOW.calm + Math.max(stirred, hovered, since) - performance.now()
    pumping = window.setTimeout(
      () => {
        slow = false
        if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 1000 })
        else go()
      },
      !slow ? FOLLOW.wait : calm > 0 ? calm + FOLLOW.wait : FOLLOW.last,
    )
  }
  const announce = (need: number) => {
    if (!following.includes(need) && !covered(need)) following.push(need)
    follow()
  }
  const needOfParts = (parts: readonly GlassPart[]) => whole(parts.reduce((sum, part) => sum | PARTS[part], 0))
  const prepare = (parts: readonly GlassPart[] = ['face', 'tab', 'lit'], later = false) => {
    const need = needOfParts(parts)
    if (later) return announce(need)
    asked.add(need)
    if (asking) return
    asking = true
    // Once every component that comes in on this commit has said what it needs.
    queueMicrotask(() => {
      asking = false
      const needs = [...asked]
      asked.clear()
      if (dead) return
      for (const face of [PARTS.face, 0]) {
        const alike = needs.filter((need) => (need & PARTS.face) === face)
        const all = alike.reduce((sum, need) => sum | need, 0)
        if (alike.length && !lightest(all, (p) => p.ready !== null)) start(all)
      }
      if (MIRROR.fade > 0) mixerOf()
      // Without it the compiling would wait for the next thing asked of the GPU, on the first frame.
      gl.flush()
      // Glass that shares a program with a part it pays for in vain gets its own, where that costs the page nothing.
      if (beside) needs.forEach(announce)
      follow()
    })
  }
  /**
   * Glass a page comes with has its plain CSS look until it is first drawn, so it waits for its
   * program without holding the page up: it is not stepped and not drawn until that program is ready
   * (`most` ms at most: past that something is wrong, and it is asked for outright). All of it that
   * is in sight is first drawn on one frame, for one glass may lie on another and has a picture of
   * it, and buttons may melt into each other. Glass that comes in later is not held back like that:
   * once the page has been touched, or has long been there (`after`, ms from its load event), or
   * when it is a surface that arrives (a dialog, a toast: the glass in a Card's frame). It waits as
   * any frame does, so that it is glass from its first frame.
   */
  const HOLD = { most: 20_000, after: 5000 }
  /** Glass that came with the page and has not been drawn yet: since when it waits, and what it was found to need, where its owner had not said. */
  type Early = { since: number; need?: number }
  const early = new Map<GlassView, Early>()
  /** What has been let go on this frame, until it is drawn. */
  const released = new Map<GlassView, Early>()
  let pressed = false
  /** Somebody has pressed glass that waits, or struck a key in it: none is held back any longer, and the page waits for the program, so that what follows is played in glass. */
  let hurried = false
  const onInput = (e: Event) => {
    if (e.type === 'pointerdown') pressed = true
    const at = e.target
    if (at instanceof Node && [...early.keys()].some((v) => hostOf(v)?.contains(at))) {
      hurried = true
      wake()
    }
    if (pressed && !early.size) for (const type of ['pointerdown', 'keydown']) window.removeEventListener(type, onInput, { capture: true })
  }
  for (const type of ['pointerdown', 'keydown']) window.addEventListener(type, onInput, { passive: true, capture: true })
  // (A finger that comes down does not count as an activation of the page until it lets go.)
  const touched = () => pressed || navigator.userActivation?.hasBeenActive !== false
  const comesWithPage = (v: GlassView) => {
    if (!beside || touched() || v.parts?.includes('frame')) return false
    const page = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    return !page?.loadEventEnd || performance.now() - page.loadEventEnd < HOLD.after
  }
  /** The program that glass with this need waits for: one that could draw it now, or the lightest on its way. */
  const awaited = (need: number) => lightest(need, (it) => !!it.ready && warmed(it)) ?? lightest(need, (it) => it.ready !== null)
  const needFor = (v: GlassView) => early.get(v)?.need ?? needOfParts(v.parts!)
  const unready = (need: number) => {
    const p = awaited(need)
    return !!p && !warmed(p)
  }
  const inSightUnready = () => [...early.keys()].some((it) => it.visible && unready(needFor(it)))
  const waits = (v: GlassView, now: number) => {
    const e = early.get(v)
    // (Out of sight nothing is drawn: it is let go, or waits, with the glass it comes into sight with.)
    if (!e || !v.visible) return false
    e.since ||= now || 1
    if (!hurried && (unready(needFor(v)) || inSightUnready()) && now - e.since < HOLD.most) return true
    early.delete(v)
    released.set(v, e)
    if (!holding()) follow()
    return false
  }
  /**
   * Glass that has been let go turns out to need more of the shader than its owner could tell (a
   * button that melts into another, a page that went dark meanwhile): it goes on waiting, for a
   * program that has it all, and so does what would be drawn after it.
   */
  const waitsOn = (v: GlassView, need: number) => {
    const e = released.get(v)
    if (!e) return false
    released.delete(v)
    if (hurried || performance.now() - e.since >= HOLD.most) return false
    if (!awaited(need) && start(need)) gl.flush()
    if (!unready(need) && !inSightUnready()) return false
    e.need = need
    early.set(v, e)
    v.dirty = true
    wake()
    return true
  }
  const u = ({ at, program }: Drawing, name: string) => {
    if (!at.has(name)) at.set(name, gl.getUniformLocation(program, name))
    return at.get(name) ?? null
  }
  // Every uniform of a frame goes through `set`, which keeps the values: a view whose frame
  // would come out exactly as the one already on its canvas is not drawn again, and nothing is
  // asked of the GPU for it. A frame that is drawn sends them with `send`: only those that differ
  // from what the program (shared by the views) already holds.
  const sent: number[] = []
  const names: string[] = []
  const sizes: number[] = []
  const set = (name: string, a: number, b?: number, c?: number, d?: number) => {
    names.push(name)
    sizes.push(b === undefined ? 1 : c === undefined ? 2 : d === undefined ? 3 : 4)
    sent.push(a, b ?? 0, c ?? 0, d ?? 0)
  }
  const send = (into: Drawing) => {
    const { held } = into
    for (let i = 0; i < names.length; i++) {
      const at = i * 4
      const a = sent[at]
      const b = sent[at + 1]
      const c = sent[at + 2]
      const d = sent[at + 3]
      let h = held.get(names[i])
      if (h && h[0] === a && h[1] === b && h[2] === c && h[3] === d) continue
      if (!h) held.set(names[i], (h = [a, b, c, d]))
      else [h[0], h[1], h[2], h[3]] = [a, b, c, d]
      const to = u(into, names[i])
      // (A part this program was made without.)
      if (!to) continue
      if (sizes[i] === 1) gl.uniform1f(to, a)
      else if (sizes[i] === 2) gl.uniform2f(to, a, b)
      else if (sizes[i] === 3) gl.uniform3f(to, a, b, c)
      else gl.uniform4f(to, a, b, c, d)
    }
  }
  /** What a view's canvas shows now: its uniforms (empty = nothing usable), its CSS box, whether it is known to be empty, and for how many draws in a row its frost has come out the same (KEEP). */
  const shown = new WeakMap<GlassView, { sent: number[]; box: string; clear?: boolean; still: number }>()

  const views = new Set<GlassView>()

  /**
   * The shared canvas is a sheet: the glasses of a frame are drawn on it side by side, and copied to
   * their own canvases together once the last one is. The first copy after a draw has the browser
   * take a picture of the whole sheet, and wait for the copy before it: glass by glass, every glass
   * of a frame paid for that. A picture of the page that has a glass in it which is still on the
   * sheet has it copied first (`settled`).
   * A new size is dearer than a copy (the canvas is made anew, and the page waits for it). So the
   * sheet grows by whole steps (`step`, px a side), and where one frame's glass does not fit on it
   * together, it is made larger once nothing moves, or for a motion that goes on (`patience`, frames).
   * `most`: as large as it gets for that (px, and px a side). `rest`: how long all has to be
   * still before what no glass on the page needs any more is let go of (ms).
   * A page comes in with all its glass on one frame, and what moves on it afterwards is one button,
   * or a few that touch. All of the sheet is copied for that one, too, so once the page is still the
   * sheet is cut to them, by smaller steps (`fit`), unless that spares less than this share (`spare`).
   */
  const SHEET = { step: 256, most: 2_000_000, side: 2048, patience: 12, rest: 1000, fit: 64, spare: 1 / 3 }
  type Placed = { v: GlassView; x: number; y: number; w: number; h: number; only: Shown[] }
  /** What lies on the sheet and is not on its own canvas yet. */
  const placed: Placed[] = []
  /** Where the next glass goes: its row's bottom, how far along it, and how tall that row is. */
  const sheet = { x: 0, y: 0, row: 0 }
  /** The sizes of the frame's glasses so far, w and h of each, how often they filled the sheet, and on how many frames in a row that has been so. */
  const laid: number[] = []
  let full = 0
  let crowded = 0
  /** The size the last such frame would have needed, if anything moved on it. */
  let wanted: { w: number; h: number } | null = null
  /** The sheet has grown: on this frame, and since it was last cut for a frame on which nothing moved (a page that came in, a new theme). */
  let grown = false
  let loose = false
  /** What its canvas shows is another picture from here on (`shows`). */
  const changed = (v: GlassView) => void ((v.canvas as GlassCanvas).shows = {})
  const copyOut = () => {
    for (const { v, x, y, w, h, only } of placed) {
      delete (v.canvas as GlassCanvas).settle
      changed(v)
      v.ctx.clearRect(0, 0, w, h)
      for (const o of only) v.ctx.drawImage(glCanvas, x + o.x, glCanvas.height - y - h + o.y, o.w, o.h, o.x, o.y, o.w, o.h)
    }
    placed.length = 0
    sheet.x = sheet.y = sheet.row = 0
  }
  /** Gives the sheet this size. (Each side that is written has the browser make it anew.) */
  const cut = (w: number, h: number) => {
    grown ||= w > glCanvas.width || h > glCanvas.height
    if (glCanvas.width !== w) glCanvas.width = w
    if (glCanvas.height !== h) glCanvas.height = h
  }
  const steps = (px: number, step = SHEET.step) => Math.ceil(px / step) * step
  /** Makes the sheet at least this large. */
  const grow = (w: number, h: number) => cut(Math.max(glCanvas.width, steps(w)), Math.max(glCanvas.height, steps(h)))
  /** The size that holds glasses of these sizes (w and h of each) so many times over, about as wide as it is tall, and `least` px wide. */
  const roomFor = (sizes: number[], times = 1, least = glCanvas.width, step = SHEET.step) => {
    let area = 0
    let w = least
    for (let i = 0; i < sizes.length; i += 2) {
      area += sizes[i] * sizes[i + 1] * times
      w = Math.max(w, sizes[i])
    }
    w = steps(Math.max(w, Math.min(SHEET.side, Math.sqrt(area))), step)
    let x = 0
    let h = 0
    let row = 0
    for (let i = 0; i < sizes.length * times; i += 2) {
      const at = i % sizes.length
      if (x + sizes[at] > w) {
        h += row
        x = row = 0
      }
      x += sizes[at]
      row = Math.max(row, sizes[at + 1])
    }
    return { w, h: Math.min(h + row, SHEET.side, Math.floor(SHEET.most / w / step) * step) }
  }
  /** The sizes (w and h of each) of the glasses on the screen whose canvases touch, the most of them that do: they are drawn on the same frames. */
  const together = () => {
    const left = [...views].filter((v) => v.visible && shown.get(v)?.clear === false).map(({ canvas }) => ({ w: canvas.width, h: canvas.height, b: canvas.getBoundingClientRect() }))
    let most: number[] = []
    let area = 0
    while (left.length) {
      const group = left.splice(-1)
      let sum = 0
      for (const { w, h, b } of group) {
        sum += w * h
        for (let i = left.length; i--; ) {
          const o = left[i].b
          if (o.left < b.right && o.right > b.left && o.top < b.bottom && o.bottom > b.top) group.push(...left.splice(i, 1))
        }
      }
      if (sum <= area) continue
      area = sum
      most = group.flatMap(({ w, h }) => [w + (w % 2), h + (h % 2)])
    }
    return most
  }
  /** Room on the sheet for a glass this large: where it begins (px, from the bottom left), on even px as in the corner, since its edge is smoothed over blocks of 2 × 2. */
  const place = (devW: number, devH: number) => {
    const w = devW + (devW % 2)
    const h = devH + (devH % 2)
    laid.push(w, h)
    if (sheet.x + w > glCanvas.width) {
      sheet.y += sheet.row
      sheet.x = sheet.row = 0
    }
    if (w > glCanvas.width || sheet.y + h > glCanvas.height) {
      if (placed.length) {
        copyOut()
        // A third sheet for one frame of a page that comes in: it holds twice what there was so far.
        if (++full > 1 && !busy) {
          const { w, h } = roomFor(laid, 2)
          grow(w, h)
        }
      }
      sheet.x = sheet.y = sheet.row = 0
      grow(w, h)
    }
    // Nothing of what it held is kept: a GPU that draws in tiles need not load it back.
    if (!placed.length) gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR])
    const at = { x: sheet.x, y: sheet.y }
    sheet.x += w
    sheet.row = Math.max(sheet.row, h)
    return at
  }
  /** The frame has drawn its glass. `moves`: something moved on it. */
  const endSheet = (moves: boolean) => {
    copyOut()
    if (full && moves) wanted = roomFor(laid)
    if (grown && !moves) loose = true
    grown = false
    crowded = full ? crowded + 1 : 0
    if (wanted && crowded >= SHEET.patience) {
      grow(wanted.w, wanted.h)
      wanted = null
    }
    full = laid.length = 0
  }
  /** Once all has been still for a while: the sheet takes the size it lacked, and what only glass that has gone made use of is let go of. */
  let tidying = 0
  const tidy = () => {
    tidying = 0
    if (dead || raf) return
    let w = 2
    let h = 2
    const sizes = new Set<string>()
    for (const { canvas } of views) {
      w = Math.max(w, canvas.width)
      h = Math.max(h, canvas.height)
      sizes.add(`${canvas.width}x${canvas.height}`)
    }
    if (loose && views.size) {
      const room = roomFor(together(), 1, w, SHEET.fit)
      const tall = steps(Math.max(h, room.h), SHEET.fit)
      const holds = room.w <= glCanvas.width && tall <= glCanvas.height
      if (!holds || room.w * tall < glCanvas.width * glCanvas.height * (1 - SHEET.spare)) cut(room.w, tall)
    } else if (wanted) grow(wanted.w, wanted.h)
    wanted = null
    loose = grown = false
    // (Up to `most` it stays as it is while there is glass: the surface that has closed may open again.)
    if (!views.size || (glCanvas.width * glCanvas.height > SHEET.most && steps(w) * steps(h) <= SHEET.most)) cut(steps(w), steps(h))
    for (const [key, l] of layersOf) {
      if (sizes.has(l.of)) continue
      for (const o of [l.back, l.front]) if (o) o.canvas.width = o.canvas.height = 0
      layersOf.delete(key)
    }
    // Glass that is empty now (a lens at rest, a surface that has closed) has its pictures painted again when it comes back.
    for (const [v, p] of painted) {
      if (!shown.get(v)?.clear) continue
      gl.deleteTexture(p.back.tex)
      gl.deleteTexture(p.front.tex)
      painted.delete(v)
    }
    for (const v of keeps.keys()) unkeep(v)
    // The two pictures a fade of the surroundings goes between, once it is over.
    for (const a of mirrored.values()) {
      if (a.since) continue
      for (const it of [a.was, a.next]) {
        gl.deleteTexture(it.tex)
        it.tex = null
        it.w = it.h = 0
      }
    }
    if (views.size) return
    for (const o of [strips.clear, strips.face, around]) o.canvas.width = o.canvas.height = 1
    glance.width = glance.height = 1
    if (frostPic.tex) gl.deleteTexture(frostPic.tex)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, blank.front)
    frostPic.tex = null
    frostPic.w = frostPic.h = 0
  }
  const tidyLater = () => {
    if (!tidying) tidying = window.setTimeout(tidy, SHEET.rest)
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let dead = false

  // Colour resolving: paint any CSS colour into a 1×1 canvas and read it back.
  const probeCanvas = document.createElement('canvas')
  probeCanvas.width = probeCanvas.height = 1
  const probe = probeCanvas.getContext('2d', { willReadFrequently: true })
  // A colour that means the same on every page and in every theme is resolved once: a scroll
  // or a hover asks for the same few again and again, and asking touches the DOM.
  const ABSOLUTE = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^()]*\)|black|white|transparent)$/i
  const resolved = new Map<string, Rgba>()
  const resolveColor = (css: string): Rgba => {
    if (!probe) return [1, 1, 1, 1]
    const fixed = ABSOLUTE.test(css) && !/currentcolor/i.test(css)
    const known = fixed ? resolved.get(css) : undefined
    if (known) return [known[0], known[1], known[2], known[3]]
    const span = document.createElement('span')
    span.style.color = css
    // Measured on <body>, never inside a host whose children are observed.
    document.body.appendChild(span)
    const computed = getComputedStyle(span).color
    span.remove()
    probe.clearRect(0, 0, 1, 1)
    probe.fillStyle = computed
    probe.fillRect(0, 0, 1, 1)
    const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data
    if (fixed) {
      if (resolved.size > 400) resolved.clear()
      resolved.set(css, [r / 255, g / 255, b / 255, a / 255])
    }
    return [r / 255, g / 255, b / 255, a / 255]
  }

  // Cursor light: shared, fades in on the first mouse move, out when the pointer leaves.
  // (`slid`: a held pointer has moved, and nothing else about it changed.)
  const pointer = { x: 0, y: 0, active: false, moved: false, slid: false, mix: 0 }

  // Pointer light (LIGHT). `beam` is the pointer that lights: where it is, what it is over
  // and which pointer is held (`id`, -1 = none).
  // Each lit view keeps its own light: how bright (a spring), where on the glass, and why.
  const beam = { x: 0, y: 0, over: null as EventTarget | null, id: -1 }
  type Lit = {
    glow: Spring
    /** The light's centre, relative to the lens centre (CSS px). */
    x: number
    y: number
    press: boolean
    key: boolean
    /** The glass's host takes no pointer events (a badge): the pointer only has to be over the glass. */
    free: boolean
    /** The body on screen, as last drawn: centre, half size and its shift from the lens centre. */
    sx: number
    sy: number
    hx: number
    hy: number
    bodyX: number
    /** A second box melted into the body (a surface that has opened), as last drawn: its centre from the lens centre, and its half size. */
    blob: { x: number; y: number; hx: number; hy: number } | null
    /** The press landed on that box: the light takes its size from it. */
    onBlob: boolean
    /** It goes by another glass's light for now (`lightOf`). */
    lent: boolean
  }
  const lights = new Map<GlassView, Lit>()
  let relit = false
  const hostOf = (v: GlassView) => v.canvas.parentElement
  /** The pointer is on this glass: inside its body, and on its host (not on something lying over it). */
  const onBlob = (s: Lit) => !!s.blob && Math.abs(beam.x - (s.sx - s.bodyX + s.blob.x)) <= s.blob.hx && Math.abs(beam.y - (s.sy + s.blob.y)) <= s.blob.hy
  const under = (v: GlassView, s: Lit) => {
    if ((Math.abs(beam.x - s.sx) > s.hx || Math.abs(beam.y - s.sy) > s.hy) && !onBlob(s)) return false
    if (s.free) return true
    const host = hostOf(v)
    return !!host && beam.over instanceof Node && host.contains(beam.over) && !host.matches(':disabled, [data-disabled], [aria-disabled="true"]')
  }
  /** A press belongs to the innermost glass under it: a button on a card lights up, the card does not. */
  const innermost = (v: GlassView) => {
    const host = hostOf(v)
    for (const [other, s] of lights) {
      const inner = hostOf(other)
      if (other !== v && !s.free && other.visible && host && inner && inner !== host && host.contains(inner) && under(other, s)) return false
    }
    return true
  }
  /**
   * A held pointer that moves changes nothing on this glass, which would be measured and compared
   * with what it shows for nothing (on every frame of a drag, all the glass of the page): the
   * pointer is not on its host, the cursor's light is out, and it has no picture to take.
   */
  const untouched = (v: GlassView) => {
    const s = lights.get(v)
    if (!s || v.follows || s.free || s.lent || s.press || s.key || pointer.mix > 0 || mirrored.get(v)?.due) return false
    return !(beam.over instanceof Node && hostOf(v)?.contains(beam.over))
  }
  /** Advances a view's light; true while it still changes. */
  const stepLight = (v: GlassView, dt: number, still: boolean) => {
    const s = lights.get(v)
    if (!s) return false
    const held = s.press || s.key
    const target = LIGHT.on && held ? LIGHT.press : 0
    if (still) {
      const changed = s.glow.x !== target
      s.glow.x = target
      s.glow.v = 0
      return changed
    }
    return stepSpring(s.glow, target, held ? { omega: (2 * Math.PI) / Math.max(LIGHT.rise, 0.01), zeta: clamp(1 - LIGHT.riseBounce, 0.05, 1) } : { omega: (2 * Math.PI) / Math.max(LIGHT.fade, 0.01), zeta: 1 }, dt)
  }

  // The flash of a press on a button (GLOW): the rule above GLOW, applied. A view that says
  // `button: true` is lit where a press lands on it (or at its centre, by Space / Enter): the
  // light comes up, holds for as long as the press does (`hold` at least) and fades as it
  // spreads. Each button keeps its own: how bright, how far it has spread, where it landed (from
  // the host's centre, px), how long it still holds, how many presses' worth is asked for, how
  // small the glass is (which set of values it takes), its height, and what holds it.
  // A surface keeps one too, for a choice pressed in it (`choice`): the same light with GLOW's
  // `select` values, measured in the choice's own height.
  type Flash = { glow: Spring; spread: Spring; x: number; y: number; hold: number; level: number; small: number; height: number; by: number; key: boolean; choice: boolean; halo: boolean; brief: boolean }
  /** What counts as a choice inside a surface. */
  const CHOICES = ':is([role=option],[role=menuitem],[data-glass-item],[data-glass-pick])'
  const flashes = new Map<GlassView, Flash>()
  const flashTune = (small: number, brief = false): typeof GLOW => {
    if (brief) return { ...flashTune(small), ...GLOW_BRIEF }
    if (small <= 0) return GLOW
    if (small >= 1) return GLOW_SMALL
    const mixed = { ...GLOW }
    for (const name of Object.keys(mixed) as (keyof typeof GLOW)[]) mixed[name] = lerp(GLOW[name], GLOW_SMALL[name], small)
    return mixed
  }
  /**
   * Light on this glass at this point (viewport px), or at its centre. Presses that land before
   * the last has faded add up. `choice`: the element chosen inside a surface, whose light it is.
   */
  const flash = (v: GlassView, x?: number, y?: number, choice?: HTMLElement, on?: HTMLElement, halo = false, brief = false) => {
    const host = hostOf(v)
    if (!host) return null
    let f = flashes.get(v)
    if (!f) flashes.set(v, (f = { glow: { x: 0, v: 0 }, spread: { x: 0, v: 0 }, x: 0, y: 0, hold: 0, level: 0, small: 0, height: 0, by: -1, key: false, choice: false, halo: false, brief: false }))
    const r = host.getBoundingClientRect()
    // A light that is still bright keeps spreading from where it is: only a fresh one starts small.
    if (f.glow.x < 0.08) f.spread.x = f.spread.v = 0
    f.x = x === undefined ? 0 : clamp(x - (r.left + r.width / 2), -r.width / 2, r.width / 2)
    f.y = y === undefined ? 0 : clamp(y - (r.top + r.height / 2), -r.height / 2, r.height / 2)
    f.choice = !!choice
    f.halo = halo
    f.brief = brief
    // (`on`: what the light is measured on, when that is not the host: a thumb in its track.)
    f.height = (choice ?? on ?? host).offsetHeight
    // (A surface takes the wide set of values, whatever its own shape.)
    f.small = choice ? 0 : 1 - smooth(2, 2.4, (on ?? host).offsetWidth / Math.max(f.height, 1))
    const tune = flashTune(f.small, f.brief)
    const share = v.button === true ? 1 : (v.flash ?? 1)
    f.level = Math.min(Math.max(f.glow.x, 0) + (choice ? tune.select : share), tune.stack * share)
    f.hold = tune.hold
    wake()
    return f
  }
  /** Advances a button's flash; true while it still changes. */
  const stepFlash = (v: GlassView, dt: number, still: boolean) => {
    const f = flashes.get(v)
    if (!f) return false
    if (still) {
      const changed = f.glow.x !== 0
      f.glow.x = f.glow.v = f.spread.x = f.spread.v = f.hold = 0
      return changed
    }
    const lit = f.by !== -1 || f.key || f.hold > 0
    const holding = f.hold > 0
    f.hold = Math.max(0, f.hold - dt)
    const tune = flashTune(f.small, f.brief)
    const a = stepSpring(f.glow, lit ? f.level : 0, { omega: lit ? tune.riseSpeed : tune.fadeSpeed, zeta: 1 }, dt)
    const b = stepSpring(f.spread, lit || f.glow.x > 0.004 ? 1 : 0, { omega: tune.spreadSpeed, zeta: 1 }, dt)
    // A press held still changes nothing: the loop rests until the hold runs out or the press ends.
    return holding || a || (b && f.glow.x > 0.004)
  }
  /** The flash as a lens's `glow`, for a lens that brings none of its own. (The canvas is scaled with the host: the light is measured on the page, so it is divided by that scale.) */
  const flashOf = (v: GlassView): GlassLens['glow'] => {
    const f = flashes.get(v)
    if (!f || f.glow.x <= 0.004) return undefined
    const tune = flashTune(f.small, f.brief)
    const k = Math.max(0.5, v.grow ?? 1)
    const far = clamp(f.spread.x)
    const reach = f.choice ? tune.selectReach + tune.selectSpread * far : tune.reach + tune.spread * far
    // (A thumb's light spills past its edge, as an open surface's does: white glass has nothing left to brighten in itself.)
    return { x: f.x / k, y: f.y / k, r: f.height * reach, amount: Math.max(0, f.glow.x) * tune.amount, blob: 1, halo: f.halo ? { around: 'body', amount: tune.halo } : undefined }
  }

  // Pull (PULL): glass a held pointer drags after itself, where the view asks for it (buttons).
  // One pointer holds one glass, the innermost under the press. The engine moves its host (CSS `translate`) and stretches it (CSS
  // `scale`, times the view's own `grow`), and lets go when the pointer does.
  type Pulled = {
    /** How far the glass has come after the pointer, each way (px). */
    x: Spring
    y: Spring
    /** The pointer that holds it: where it pressed, where it is, and where the glass rested then. */
    by: { id: number; x: number; y: number; nowX: number; nowY: number; cx: number; cy: number; lastX: number; lastY: number; size: number } | null
    /** How fast the glass's own place on the page moves while held (px/s, smoothed). */
    driftX: number
    driftY: number
    /** The host's own CSS `translate` (a centring class), which the pull adds to. */
    own: string[] | null
    /** What the engine last wrote on the host. */
    moved: string
    scaled: string
  }
  const pulls = new Map<GlassView, Pulled>()
  const pulledOf = (v: GlassView) => {
    let p = pulls.get(v)
    if (!p) pulls.set(v, (p = { x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, by: null, driftX: 0, driftY: 0, own: null, moved: '', scaled: '' }))
    return p
  }
  /** The centre of the glass on screen where it rests, without the pull. */
  const restOf = (host: HTMLElement, p: Pulled) => {
    const r = host.getBoundingClientRect()
    return { x: r.left + r.width / 2 - p.x.x, y: r.top + r.height / 2 - p.y.x }
  }
  const letGo = (v: GlassView, p: Pulled) => {
    p.by = null
    v.held = false
  }
  /** Advances a view's pull and writes its host's `translate` and `scale`; true while it still moves. */
  const stepPull = (v: GlassView, dt: number, still: boolean) => {
    const p = pulls.get(v)
    if (!p && v.grow === undefined) return false
    const host = hostOf(v)
    if (!host) return false
    const s = p ?? pulledOf(v)
    if (s.by && (v.pull !== true || !PULL.on)) letGo(v, s)
    let sx = 1
    let sy = 1
    let moving = false
    if (still) {
      s.x.x = s.x.v = s.y.x = s.y.v = s.driftX = s.driftY = 0
    } else if (s.by || s.x.x !== 0 || s.y.x !== 0 || s.x.v !== 0 || s.y.v !== 0 || s.driftX !== 0 || s.driftY !== 0) {
      const w = Math.max(host.offsetWidth, 1)
      const h = Math.max(host.offsetHeight, 1)
      const size = Math.max(w, h)
      const small = size <= PULL.smallUntil
      let tx = 0
      let ty = 0
      const by = s.by
      if (by) {
        const at = restOf(host, s)
        // Small glass: how far the pointer has gone since the press. Larger: how far past the edge it is.
        const dx = small ? by.nowX - by.x - (at.x - by.cx) : by.nowX - clamp(by.nowX, at.x - w / 2, at.x + w / 2)
        const dy = small ? by.nowY - by.y - (at.y - by.cy) : by.nowY - clamp(by.nowY, at.y - h / 2, at.y + h / 2)
        const limit = small ? PULL.smallReach + PULL.smallReachPerPx * size : Math.min(PULL.reachMax, PULL.reach + PULL.reachPerPx * size)
        tx = rubberBand(dx, limit, PULL.resistance)
        ty = rubberBand(dy, limit, PULL.resistance)
        if (dt > 0) {
          s.driftX += ((at.x - by.lastX) / dt - s.driftX) * Math.min(1, dt * PULL.driftIn)
          s.driftY += ((at.y - by.lastY) / dt - s.driftY) * Math.min(1, dt * PULL.driftIn)
        }
        by.lastX = at.x
        by.lastY = at.y
      } else {
        s.driftX = Math.abs(s.driftX) < 1 ? 0 : s.driftX * Math.exp(-dt * PULL.driftOut)
        s.driftY = Math.abs(s.driftY) < 1 ? 0 : s.driftY * Math.exp(-dt * PULL.driftOut)
      }
      const spring = by ? { omega: (2 * Math.PI) / (PULL.follow + PULL.followPerPx * by.size), zeta: 1 } : { omega: (2 * Math.PI) / PULL.release, zeta: 1 - PULL.releaseBounce }
      const mx = stepSpring(s.x, tx, spring, dt)
      const my = stepSpring(s.y, ty, spring, dt)
      const most = small ? PULL.smallStretchMax : PULL.stretchMax
      const along = (pull: Spring, length: number, drift: number) =>
        Math.min(most, (PULL.stretch * Math.abs(pull.x)) / length + PULL.stretchPerSpeed * Math.abs(pull.v) + PULL.stretchPerDrift * Math.abs(drift))
      const kx = along(s.x, w, s.driftX)
      const ky = along(s.y, h, s.driftY)
      sx = (1 + kx) / Math.sqrt(1 + ky)
      sy = (1 + ky) / Math.sqrt(1 + kx)
      moving = !!by || mx || my || s.driftX !== 0 || s.driftY !== 0
    }
    const on = Math.abs(s.x.x) > 0.01 || Math.abs(s.y.x) > 0.01
    const px = `${s.x.x.toFixed(3)}px`
    const py = `${s.y.x.toFixed(3)}px`
    const moved = !on ? '' : s.own ? `calc(${s.own[0]} + ${px}) calc(${s.own[1] ?? '0px'} + ${py})` : `${px} ${py}`
    const grow = v.grow ?? 1
    const even = Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4
    const scaled = even ? (grow === 1 ? '' : grow.toFixed(4)) : `${(grow * sx).toFixed(5)} ${(grow * sy).toFixed(5)}`
    // The frame that brings the host to rest is still drawn: a view that draws the pull itself (see `pulled`) must see it end.
    if (moved !== s.moved || scaled !== s.scaled) moving = true
    if (moved !== s.moved) host.style.translate = s.moved = moved
    if (scaled !== s.scaled) host.style.scale = s.scaled = scaled
    const at = v.pulled ?? (v.pulled = { x: 0, y: 0, sx: 1, sy: 1 })
    at.x = on ? s.x.x : 0
    at.y = on ? s.y.x : 0
    at.sx = even ? 1 : sx
    at.sy = even ? 1 : sy
    return moving
  }

  /** The way the cursor light comes from for a lens (uLightDir, as an angle), and how much the rim leans to it (uLightMix). */
  const aimOf = (m: GlassLens) => {
    const dx = pointer.x - m.screenX
    const dy = pointer.y - m.screenY
    const d = Math.hypot(dx, dy)
    // The light turns in half-degree steps (one step is less than a level of rim light on an
    // 8-bit screen), and stays put while it is off: a cursor moving far away, or over glass
    // without cursor light, leaves the frame as it is.
    const mix = m.cursorLight || m.face?.follow ? pointer.mix : 0
    const aim = mix > 0 && d > 0.5 ? (Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) * Math.PI) / 360 : -Math.PI / 2
    return { aim, mix }
  }
  /** A glass's light of a press (LIGHT) as its shader takes it (uLight): centre and radius (canvas px, from the lens centre) and how white; null while it is out. */
  const shineOf = (lit: Lit, m: GlassLens): [number, number, number, number] | null => {
    const shine = LIGHT.on && m.pointerLight !== false ? clamp(lit.glow.x) : 0
    if (shine <= 0) return null
    const pageL = 0.2126 * m.surface[0] + 0.7152 * m.surface[1] + 0.0722 * m.surface[2]
    // (A press on a surface beside the control takes the surface's size, not the control's.)
    const side = lit.onBlob && lit.blob ? Math.max(lit.blob.hx, lit.blob.hy) : Math.max(m.hx, m.hy)
    const span = clamp(LIGHT.size * 2 * side, LIGHT.sizeMin, Math.max(LIGHT.sizeMin, LIGHT.sizeMax))
    return [lit.x, lit.y, span, shine * clamp(lerp(LIGHT.strengthDark, LIGHT.strength, smooth(0.25, 0.6, pageL)))]
  }

  // Cohesion (COHESION): buttons near each other melt into one body. On a frame that changes a
  // button, every button on screen is measured as it is (its body on the page, and what its look
  // depends on), and each takes the ones within reach, nearest first, four at most. `nears` holds
  // what its shader is given for them (uNear… in FRAGMENT): NEAR_VALUES numbers (nine vec4) for each.
  type Melt = {
    /** The dialog it is in (null: none), once it has been asked for (`dialogOf`). */
    dialog?: Element | null
    v: GlassView
    m: GlassLens
    host: Element
    /** Screen px per canvas px, and the lens centre on screen (the canvas's own (cx, cy)). */
    g: number
    sx: number
    sy: number
    /** The body on screen: centre, half size, corner radius and the radius its bend follows (px). */
    x: number
    y: number
    hx: number
    hy: number
    r: number
    fr: number
    /** Its height at rest, and one of its design units, on screen (px). */
    rest: number
    du: number
  }
  const NEAR = 4
  const NEAR_NAMES = Array.from({ length: NEAR }, (_, i) =>
    ['uNear', 'uNearShape', 'uNearTint', 'uNearLine', 'uNearLook', 'uNearShade', 'uNearMirror', 'uNearGlow', 'uNearLight'].map((name) => `${name}[${i}]`),
  )
  const NEAR_PAIR = Array.from({ length: NEAR }, (_, i) => `uNearPair[${i}]`)
  /** Per neighbour: its vec4s, then whether its canvas lies over this one's and how joined the two are. */
  const NEAR_VALUES = NEAR_NAMES[0].length * 4 + 2
  /** How much a lens mirrors of its surroundings (see `mirror` in `draw`): only clear glass does. */
  const mirrorOf = (m: GlassLens) => (m.refraction ? m.strength * Math.max(0, m.tune?.mirror ?? 1) * clamp((1 - (m.face?.kitLight ?? m.refraction.frost)) / 0.4) : 0)
  /** How far into the glass the mirrored band goes, how far the rim looks, and how soft the picture is (CSS px; see uMirror.z, uReach and uSoft). */
  const mirrorShapeOf = (m: GlassLens) => {
    const reached = m.reflection ? clamp(m.reflection.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax)) : 0
    const deep = Math.max(0.01, MIRROR.depth) * Math.max(1, Math.min(m.hx, m.hy, reached || Infinity))
    return { deep, reach: mirrorOf(m) > 0 && m.reflection ? reached : 0, soft: Math.max(0, MIRROR.soft) * reached }
  }
  /** Two buttons this near (px) can be brought together by a pull or a swell (PULL): what melts them is made ready before one does. */
  const NEARBY = 28
  const nearby = new Set<number>()
  const nears = new Map<GlassView, number[]>()
  /** The buttons that were on screen when they were last measured: one that comes or goes changes its neighbours. */
  let shownButtons = new Set<GlassView>()
  let meltsChanged = false
  const measure = (v: GlassView, m: GlassLens | null | undefined): Melt | null => {
    const host = hostOf(v)
    if (!host || !m || m.width < 2 || m.height < 2) return null
    const g = m.scale && m.scale > 0 ? m.scale : 1
    const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5))
    const band = m.refraction ? (m.band ?? 0) * m.unit : 0
    return {
      v,
      m,
      host,
      g,
      sx: m.screenX,
      sy: m.screenY,
      x: m.screenX + m.bodyX * g,
      y: m.screenY,
      hx: Math.max(m.hx, 0.5 * m.unit) * g,
      hy: Math.max(m.hy, 0.5 * m.unit) * g,
      r: radius * g,
      fr: Math.min(Math.max(radius, band), Math.max(0, Math.min(m.hx, m.hy) - 0.5)) * g,
      rest: DESIGN_HEIGHT * m.unit * g,
      du: m.unit * g,
    }
  }
  /** The dialog a button is in, if any. */
  const dialogOf = (it: Melt) => (it.dialog === undefined ? (it.dialog = it.host.closest('dialog, [role="dialog"], [role="alertdialog"]')) : it.dialog)
  /** A host's own z-index (0 when it has none): read for the glasses that melt only, two a pair. */
  const stackOf = (host: Element) => Number.parseInt(getComputedStyle(host).zIndex) || 0
  /**
   * What glass `a` takes for its neighbour `b` (see uNear… in FRAGMENT), in a's design units, at
   * bridge softness `k` (screen px), the two `join`ed this much (0 = apart, 1 = one body for the light).
   */
  const nearValues = (a: Melt, b: Melt, k: number, join: number, out: number[]) => {
    const to = 1 / a.du
    const m = b.m
    const r = m.refraction
    const width = m.border ? Math.max(0, m.borderWidth ?? 1) : 0
    const line = m.border ?? m.color
    out.push((b.x - a.sx) * to, (b.y - a.sy) * to, b.hx * to, b.hy * to)
    out.push(b.r * to, b.fr * to, Math.max(k * to, 1e-3), Math.max(m.bevel, 2) * b.du * to)
    out.push(m.color[0], m.color[1], m.color[2], r ? clamp(r.frost) : 0)
    out.push(line[0], line[1], line[2], width > 0 ? clamp(m.borderAlpha ?? 1) : 0)
    out.push((r?.refract ?? 0) * b.du * to, r ? 1 : 0, width * b.g * to, aimOf(m).aim)
    out.push(m.shadow * m.strength, m.shadowSoftness * b.du * to, m.shadowOffset * b.du * to, b.du * to)
    const shapeB = mirrorShapeOf(m)
    const mine = mirrorOf(a.m)
    out.push(shapeB.deep * b.g * to, shapeB.reach * b.g * to, shapeB.soft * b.g * to, mine > 0 ? mirrorOf(m) / mine : 0)
    // Its light of a press, where it is on screen.
    const glow = m.glow ?? flashOf(b.v)
    if (glow) out.push((b.sx + glow.x * b.g - a.sx) * to, (b.sy + glow.y * b.g - a.sy) * to, glow.r * b.g * to, Math.max(0, glow.amount))
    else out.push(0, 0, 1, 0)
    const lit = lights.get(b.v)
    const light = lit ? shineOf(lit, m) : null
    if (light) out.push((b.sx + light[0] * b.g - a.sx) * to, (b.sy + light[1] * b.g - a.sy) * to, light[2] * b.g * to, light[3])
    else out.push(0, 0, 1, 0)
    // Glass later on the page is painted over glass before it, unless a z-index of theirs says otherwise.
    const [under, over] = [stackOf(a.host), stackOf(b.host)]
    out.push((under !== over ? over > under : a.host.compareDocumentPosition(b.host) & Node.DOCUMENT_POSITION_FOLLOWING) ? 1 : 0, join)
  }
  /**
   * Measures every button on screen and works out each one's neighbours. `lensOf` holds the lenses
   * already read this frame; any other is read now. Returns the views whose neighbours (as their
   * shaders take them) changed, and those whose `near` changed, which must paint what lies behind again.
   */
  const cohere = (lensOf: Map<GlassView, GlassLens | null>) => {
    const pool: Melt[] = []
    const showing = new Set<GlassView>()
    for (const v of views) {
      if (v.button !== true || !v.visible) continue
      showing.add(v)
      let m = lensOf.get(v)
      if (m === undefined) lensOf.set(v, (m = v.lens(false)))
      const at = measure(v, m)
      if (at) pool.push(at)
    }
    shownButtons = showing
    const changed = new Set<GlassView>()
    const regrouped = new Set<GlassView>()
    const melted = new Set<GlassView>()
    for (const a of pool) {
      const found: { b: Melt; gap: number; k: number; join: number }[] = []
      for (const b of pool) {
        if (b === a) continue
        const soft = cohesionSoftness(Math.min(a.rest, b.rest))
        if (soft <= 0) continue
        const gap = Math.max(Math.abs(b.x - a.x) - a.hx - b.hx, Math.abs(b.y - a.y) - a.hy - b.hy)
        // (Most pairs of a page are nowhere near each other: the page is asked about the others only.)
        if (gap >= Math.max(soft, NEARBY)) continue
        // Buttons behind a dialog can share its screen coordinates, but not its glass.
        if (dialogOf(a) !== dialogOf(b) || a.host.contains(b.host) || b.host.contains(a.host)) continue
        if (gap < NEARBY) {
          const need = needOf(a.m, true, false)
          if (!nearby.has(need)) {
            nearby.add(need)
            announce(need)
          }
        }
        // The bridge eases in as they near each other: none at `soft` apart, all of it at half that.
        const k = soft * (1 - smooth(0.5, 1, gap / soft))
        // Joined from the moment the bridge forms (half of `soft` apart), fully once it has some body
        // (a quarter of `soft` apart); for the light, by as much as COHESION.light lets it run on.
        if (k > 0.05) found.push({ b, gap, k, join: (1 - smooth(soft / 4, soft / 2, gap)) * clamp(COHESION.light) })
      }
      found.sort((p, q) => p.gap - q.gap)
      // (One that waits for its first drawing waits for a program that has this too.)
      const e = found.length ? early.get(a.v) : undefined
      if (e) {
        e.need = needOf(a.m, true, passOf(a.m, Math.min(window.devicePixelRatio || 1, 2)) > 0)
        if (!awaited(e.need) && start(e.need)) gl.flush()
      }
      const values: number[] = []
      const hosts: Element[] = []
      for (const { b, k, join } of found.slice(0, NEAR)) {
        nearValues(a, b, k, join, values)
        hosts.push(b.host)
      }
      const was = nears.get(a.v)
      if ((was?.length ?? 0) !== values.length || values.some((x, i) => x !== was![i])) changed.add(a.v)
      if (values.length) {
        nears.set(a.v, values)
        melted.add(a.v)
      } else nears.delete(a.v)
      const before = a.v.near ?? []
      if (before.length !== hosts.length || hosts.some((h) => !before.includes(h))) {
        a.v.near = hosts.length ? hosts : undefined
        regrouped.add(a.v)
      }
    }
    // A button that has left the screen (or the page) melts into nothing any more.
    for (const v of [...nears.keys()]) {
      if (melted.has(v)) continue
      nears.delete(v)
      changed.add(v)
    }
    return { changed, regrouped }
  }

  /**
   * Where glass with `refraction.part` reads its picture of the page, in device px of its canvas:
   * null where that is not bounded (see `part`), or is most of the canvas anyway.
   * The shader reads the page (`bent` in FRAGMENT) only where the glass covers the pixel, within
   * under 1.5 CSS px of its edge, at `uCenter + local / (uMag·h + 1)`, pushed `refract·(1 + 0.35
   * uDisp)` design units at most, and down the mip levels to max(blurCenter, blurEdge) +
   * uBlurShift: a reading of level k and its neighbours come from within 2^(k+2) px of level 0,
   * on canvases of odd sizes too. A face reads inwards of its edge, but for its outermost px,
   * which sees as far out as `outer` in faceGlass, 16 CSS px or half its lesser half; round each
   * point its frost gathers to 2.5 times its softness (faceFrost), and its clear rim is read at
   * uBlurShift + 1.4. The part is rounded out to PART.grain px, so that the canvas it
   * is copied into (which only grows) reaches its size in a few steps.
   */
  const PART = { grain: 32, most: 0.85 }
  const partOf = (v: GlassView, m: GlassLens, dpr: number, devW: number, devH: number, skip: number): Part | null => {
    const r = m.refraction
    if (!r?.part || skip || r.tab || (r.blur ?? 0) > 0 || (r.radial ?? 0) > 0 || (r.bezel && r.bezel.depth > 0) || r.magnify <= -1) return null
    if (m.blob || (m.droplet && m.droplet.r > 0) || m.droplets?.length) return null
    if (v.button === true && COHESION.on && nears.get(v)?.length) return null
    const unit = m.unit
    const s = r.magnify >= 0 ? 1 : 1 / (1 + r.magnify)
    const hx = Math.max(m.hx, unit / 2) + 2
    const hy = Math.max(m.hy, unit / 2) + 2
    let push = Math.abs(r.refract) * (1 + 0.35 * Math.abs(r.dispersion)) * unit
    const shift = Math.log2(Math.max((unit * dpr) / 2.27, 1e-3))
    let lod = Math.max(r.blurCenter, r.blurEdge) + shift
    if (m.face) {
      const frost = Math.max(0, m.face.frost ?? 0)
      push = Math.max(push, Math.max(16, Math.min(hx, hy) / 2) + 2.5 * frost)
      lod = Math.max(lod, Math.log2(Math.max(frost * 0.8 * dpr, 1)) - 0.5, Math.max(shift, 0) + 1.4)
    }
    const reach = 2 ** (Math.ceil(Math.max(lod, 0)) + 2) + 4
    // (A reading past the canvas is one of its edge.)
    const span = (lo: number, hi: number, size: number) => {
      const from = Math.max(0, Math.floor(clamp(lo * dpr, 0, size) - reach))
      const to = Math.min(size, Math.ceil(clamp(hi * dpr, 0, size) + reach))
      const length = Math.min(size, Math.ceil((to - from) / PART.grain) * PART.grain)
      return [Math.max(0, Math.min(from, size - length)), length]
    }
    const [x, w] = span(m.cx + Math.min(0, s * (m.bodyX - hx)) - push, m.cx + Math.max(0, s * (m.bodyX + hx)) + push, devW)
    const [y, h] = span(m.cy - s * hy - push, m.cy + s * hy + push, devH)
    return w * h < PART.most * devW * devH ? { x, y, w, h } : null
  }
  /** The texture holds all of what the glass reads (a part of the picture, or all of it). */
  const holds = (held: Part | null, part: Part | null) =>
    !held || (!!part && held.x <= part.x && held.y <= part.y && held.x + held.w >= part.x + part.w && held.y + held.h >= part.y + part.h)

  /**
   * Where a frame of the glass is anything but empty, in device px of its canvas (the top row
   * first): the body and the shadow it casts. Null: all of the canvas, or most of it anyway.
   * Past the body's edge (under two device px of it, where the edge is smoothed) the shader writes
   * the shadow alone, and the shadow is nothing where the body is further off than it reaches: its
   * near part ends `shadowSoftness` design units from the body moved down by `shadowOffset`, its
   * far part 1.5 × that from the body moved down by 1.6 × that (`near` and `far` in FRAGMENT; a
   * rounded box is never nearer than the box around it). So only that much of the canvas is asked
   * of the GPU and copied out: on a canvas much larger than its glass (a thumb that travels along
   * a track) the rest was worked out pixel by pixel to come out empty.
   * Not bounded this way: a halo (light past the edge), a blob or droplets (more than the body),
   * glass melted into another.
   */
  const SHOWN = { pad: 3, most: 0.85 }
  type Shown = { x: number; y: number; w: number; h: number }
  const shownOf = (m: GlassLens, dpr: number, devW: number, devH: number, melted: number, halo: boolean): Shown | null => {
    if (melted || halo || m.blob || (m.droplet && m.droplet.r > 0) || m.droplets?.length) return null
    const unit = m.unit
    // (Design units, as the shader has them: uHalf, uShadowSoft, uShadowOffset.)
    const hx = Math.max(m.hx / unit, 0.5)
    const hy = Math.max(m.hy / unit, 0.5)
    let side = hx
    let up = hy
    let down = hy
    if (m.face) {
      const reach = (2.6 * m.face.shadow.sigma + m.face.shadow.y + 3) / unit
      side = hx + reach
      up = hy + reach
      down = hy + reach
    }
    // (A face on its way out lies over the kit's own glass, which casts its own shadow meanwhile.)
    if ((!m.face || (m.face.share ?? 1) < 1) && m.shadow * m.strength > 0) {
      const soft = m.shadowSoftness
      const off = m.shadowOffset
      if (!(soft > 0) || !Number.isFinite(off)) return null
      side = Math.max(side, hx + 1.5 * soft)
      up = Math.max(up, hy + Math.max(0, soft - off, 1.5 * soft - 1.6 * off))
      down = Math.max(down, hy + Math.max(0, soft + off, 1.5 * soft + 1.6 * off))
    }
    const k = unit * dpr
    const cx = (m.cx + m.bodyX) / unit
    const cy = m.cy / unit
    const x0 = Math.max(0, Math.floor((cx - side) * k) - SHOWN.pad)
    const x1 = Math.min(devW, Math.ceil((cx + side) * k) + SHOWN.pad)
    const y0 = Math.max(0, Math.floor((cy - up) * k) - SHOWN.pad)
    const y1 = Math.min(devH, Math.ceil((cy + down) * k) + SHOWN.pad)
    if (!(x1 > x0 && y1 > y0)) return null
    return (x1 - x0) * (y1 - y0) < SHOWN.most * devW * devH ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null
  }
  /**
   * What of `all` lies in these boxes (`shows`, CSS px), in device px. Their sides are rounded, not
   * taken outwards: boxes side by side stay so, where a line in both would be copied over itself.
   */
  const partsOf = (boxes: NonNullable<GlassLens['shows']>, all: Shown, dpr: number): Shown[] => {
    const at = (side: number, from: number, size: number) => clamp(Math.round(side * dpr), from, from + size)
    return boxes
      .map((b) => {
        const x = at(b.x, all.x, all.w)
        const y = at(b.y, all.y, all.h)
        return { x, y, w: at(b.x + b.w, all.x, all.w) - x, h: at(b.y + b.h, all.y, all.h) - y }
      })
      .filter((b) => b.w > 0 && b.h > 0)
  }

  /**
   * `kept`: nothing asked for this frame but a picture of the surroundings on its way to the next: the page's picture is kept, whatever its age.
   * `lightOnly`: only the light moved; the page's picture is kept too while the pointer is not near (POINTER_NEAR).
   */
  /**
   * The frost of a face is most of what the GPU does for it: 32 readings of the page for every
   * pixel. And while a press fades, the pointer's light goes round the rim, or what surrounds the
   * glass changes colour, it comes out the same on every frame. So once that has gone on for `after`
   * draws, the frost is written down, one of its three colours on each of the next three beside the
   * glass as ever, and read from then on. Every bit of it is kept: the glass comes out as it would
   * have. `most`: what is kept at one time, all glass together (px of glass, 12 bytes each).
   */
  const KEEP = { after: 3, most: 2_500_000 }
  /** The frost of one glass: the box of its canvas it covers (px, from the bottom left), and how many of its colours are written. */
  type Kept = { tex: WebGLTexture; x: number; y: number; w: number; h: number; colours: number }
  const keeps = new Map<GlassView, Kept>()
  const keepFbo = gl.createFramebuffer()
  /** What the frost is not worked out from: the lights, and where the picture of the surroundings lies. Everything a frame sends that is not named here counts as the frost's. */
  const LIGHTS = new Set(['uFaceAim', 'uLightDir', 'uLightMix', 'uGlow', 'uGlowHalo', 'uGlowBlob', 'uLight', 'uAroundBox', 'uAroundScale', 'uReach', ...NEAR_NAMES.flatMap((of) => of.filter((name) => /Glow|Light/.test(name)))])
  /** And of these, only the last of the four (how far a rim's light follows the pointer, and where that light comes from). */
  const LEANS = new Set([...NEAR_NAMES.flatMap((of) => of.filter((name) => /Look/.test(name)))])
  /** This frame's frost is worked out from the same numbers as that of the frame that sent `was`. */
  const steady = (was: number[]) => {
    if (was.length !== sent.length) return false
    for (let i = 0; i < names.length; i++) {
      const at = i * 4
      if (was[at] === sent[at] && was[at + 1] === sent[at + 1] && was[at + 2] === sent[at + 2] && (was[at + 3] === sent[at + 3] || LEANS.has(names[i]))) continue
      if (!LIGHTS.has(names[i])) return false
    }
    return true
  }
  const unkeep = (v: GlassView) => {
    const k = keeps.get(v)
    if (!k) return
    // (What is still attached somewhere is not given back.)
    gl.bindFramebuffer(gl.FRAMEBUFFER, keepFbo)
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.activeTexture(gl.TEXTURE6)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, noFrost)
    gl.deleteTexture(k.tex)
    keeps.delete(v)
  }
  /** Where this glass's frost is kept: its body's box, or its whole canvas where it is more than its body. Undefined: there is no room for it. */
  const keepOf = (v: GlassView, m: GlassLens, dpr: number, devW: number, devH: number, melted: number): Kept | undefined => {
    const more = melted > 0 || !!m.blob || (m.droplet?.r ?? 0) > 0 || !!m.droplets?.length
    const hx = Math.max(m.hx, m.unit / 2)
    const hy = Math.max(m.hy, m.unit / 2)
    // (Two px of room: the edge is smoothed over the px just outside it. And from an even px: the
    // GPU works out how fast the shape falls off in blocks of 2 × 2 px, which have to be the same
    // ones the glass is drawn in, or a px at the very edge is glass there and none here.)
    const even = (px: number) => Math.max(0, 2 * Math.floor(px / 2) - 2)
    const x = more ? 0 : even((m.cx + m.bodyX - hx) * dpr)
    const y = more ? 0 : even(devH - (m.cy + hy) * dpr)
    const w = (more ? devW : Math.min(devW, Math.ceil((m.cx + m.bodyX + hx) * dpr) + 2)) - x
    const h = (more ? devH : Math.min(devH, Math.ceil(devH - (m.cy - hy) * dpr) + 2)) - y
    if (!(w > 0 && h > 0)) return undefined
    let k = keeps.get(v)
    if (k && (k.w !== w || k.h !== h)) unkeep(v)
    else if (k) {
      k.x = x
      k.y = y
      return k
    }
    let all = w * h
    for (const it of keeps.values()) all += it.w * it.h
    if (all > KEEP.most) return undefined
    k = { tex: gl.createTexture()!, x, y, w, h, colours: 0 }
    gl.activeTexture(gl.TEXTURE6)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, k.tex)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, w, h, 3)
    keeps.set(v, k)
    return k
  }
  const draw = (v: GlassView, refresh: boolean, repaint: boolean, read?: GlassLens | null, kept = false, lightOnly = false) => {
    if (dead) return
    // (Drawn twice on one frame: the first would be copied over the second.)
    if ((v.canvas as GlassCanvas).settle) copyOut()
    const m = read !== undefined ? read : v.lens(refresh)
    let on = shown.get(v)
    if (!on) shown.set(v, (on = { sent: [], box: '', still: 0 }))
    if (!m || m.width < 2 || m.height < 2) {
      if (!on.clear) {
        changed(v)
        v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height)
      }
      on.clear = true
      on.sent.length = 0
      return
    }
    // Glass that is not held back (the lens of tabs whose value the page sets as it comes in) lies
    // on glass that is: none waits any longer, and all of it is drawn on the next frame.
    if (!v.parts && !hurried && holding()) {
      hurried = v.dirty = true
      return wake()
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    if (released.has(v) && waitsOn(v, needOf(m, v.button === true && !!nears.get(v)?.length, passOf(m, dpr) > 0))) return
    // The canvas's box is written only when it changes.
    const box = `${m.left}|${m.top}|${m.width}|${m.height}`
    if (box !== on.box) {
      on.box = box
      const st = v.canvas.style
      st.left = `${m.left}px`
      st.top = `${m.top}px`
      st.width = `${m.width}px`
      st.height = `${m.height}px`
    }
    const devW = Math.max(2, Math.round(m.width * dpr))
    const devH = Math.max(2, Math.round(m.height * dpr))
    if (v.canvas.width !== devW || v.canvas.height !== devH) {
      changed(v)
      v.canvas.width = devW
      v.canvas.height = devH
      on.sent.length = 0
    }

    // Nothing is asked of the GPU until this frame is known to differ from the one on the canvas:
    // the layers are painted here, on plain 2D canvases, and put into their textures at the end.
    const unit = m.unit
    const r = m.refraction
    /** The layers are the ones this view was last drawn with. */
    let fresh = true
    let p: Painted | undefined
    /** The layers painted on this frame, to upload, and whether the front one is among them. */
    let layers: Layers | undefined
    let onTop = false
    // A painter that takes only `back` has no front layer: none is cleared or uploaded.
    const fronted = !!r && r.front !== false && r.paint.length > 1
    const skip = backSkipOf(m, dpr)
    /** What of the page's picture the glass reads (`refraction.part`): null = all of it. */
    const part = r?.part ? partOf(v, m, dpr, devW, devH, skip) : null
    if (r) {
      p = painted.get(v)
      if (!p) painted.set(v, (p = { back: { tex: null, w: 0, h: 0 }, front: { tex: null, w: 0, h: 0 }, w: 0, h: 0, skip: 0, at: 0, held: null, levels: false, near: -Infinity }))
      const now = performance.now()
      const sized = p.w === devW && p.h === devH && p.skip === skip
      // (A texture that holds only a part of the picture is painted again once the glass reads past it.)
      const held = holds(p.held, part)
      if (pointer.active && Math.abs(pointer.x - m.screenX) <= m.width / 2 + POINTER_NEAR.reach && Math.abs(pointer.y - m.screenY) <= m.height / 2 + POINTER_NEAR.reach) p.near = now
      const away = lightOnly && now - p.near > POINTER_NEAR.after
      fresh = !repaint && sized && held && (kept || away || now - p.at < REPAINT_EVERY)
      if (!fresh) {
        // The page's picture, smaller where the frost never reads it at full size (BACK_SKIP),
        // and fitted to its canvas, so that it covers the glass's canvas exactly as before.
        const bw = skip ? Math.max(2, Math.ceil(devW / 2 ** skip)) : devW
        const bh = skip ? Math.max(2, Math.ceil(devH / 2 ** skip)) : devH
        const l = layersFor(bw, bh, fronted ? devW : 0, fronted ? devH : 0, `${devW}x${devH}`)
        l.back.ctx!.setTransform(1, 0, 0, 1, 0, 0)
        l.back.ctx!.clearRect(0, 0, bw, bh)
        if (skip) l.back.ctx!.setTransform(bw / m.width, 0, 0, bh / m.height, 0, 0)
        else l.back.ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
        if (fronted && l.front) {
          l.front.ctx!.setTransform(1, 0, 0, 1, 0, 0)
          l.front.ctx!.clearRect(0, 0, devW, devH)
          l.front.ctx!.setTransform(dpr, 0, 0, dpr, 0, 0)
        }
        // A painter that says nothing changed keeps the textures it already has.
        const kept = sized && held && (!fronted || (!!p.front.tex && p.front.w === devW && p.front.h === devH))
        const said = r.paint(l.back.ctx!, (l.front ?? front).ctx!, kept)
        fresh = (said === false || said === 'same') && sized && held
        if (said === 'same') p.at = now
        if (!fresh) {
          layers = l
          onTop = fronted && !(kept && said === 'back')
          p.w = devW
          p.h = devH
          p.skip = skip
          p.at = now
        }
      }
    }
    sent.length = names.length = sizes.length = 0
    // The surroundings, for the reflection. The picture is taken when it is first needed, and
    // again when sizes and colours are re-read or the canvas changes size, AROUND_EVERY apart at
    // most (a change that comes sooner waits its turn). A scroll takes none: what surrounds the
    // glass rides along. Until then the picture stays where it was taken, even if the canvas has
    // moved since.
    // Only clear glass mirrors: in full while its own colour covers it no more than a clear
    // button's tint does (0.6), less as the cover grows, and not at all once the glass is its
    // own colour (tinted glass, a lens frosted over at rest, a control painted in its fill).
    // Unlit glass mirrors nothing either. Glass that mirrors nothing takes no picture.
    // (Unlit is a strength of 1e-4, never 0: the shadow is divided by it. A mirror that faint is
    // under a thousandth of a level on screen, and its picture was a walk of the page for nothing.)
    const clear = r ? clamp((1 - (m.face?.kitLight ?? r.frost)) / 0.4) : 0
    const mirror = m.strength * Math.max(0, m.tune?.mirror ?? 1) * clear
    /** The face's own light reads the surroundings, further out than the kit's. */
    const faceLit = !!m.face && m.face.kitLight === undefined
    const f = faceLit || mirror > 1e-3 ? m.reflection : undefined
    if (refresh && m.reflection && !f) {
      const idle = mirrored.get(v)
      if (idle) idle.due = true
    }
    /** A picture of the surroundings taken on this frame, to upload. */
    let picture: Mirrored | undefined
    /** That picture shows something new: the rim goes over to it from this frame on (MIRROR.fade). */
    let begun = false
    /** The surroundings this view has, and how much of the new picture is in them on this frame (-1 = all of it, as ever). */
    let seen: Mirrored | undefined
    let share = -1
    if (f) {
      let a = mirrored.get(v)
      if (!a) {
        // What mixes two pictures is made by the first picture at the latest (it is started with the
        // first program), and not on the frame a neighbour first changes colour.
        if (MIRROR.fade > 0) mixerOf()
        mirrored.set(
          v,
          (a = {
            pic: { tex: null, w: 0, h: 0 },
            was: { tex: null, w: 0, h: 0 },
            next: { tex: null, w: 0, h: 0 },
            since: 0,
            over: 0,
            even: false,
            dx: 0,
            dy: 0,
            glance: null,
            w: 0,
            h: 0,
            at: 0,
            left: 0,
            top: 0,
            reach: 0,
            due: true,
            timer: 0,
            busy: false,
          }),
        )
      }
      seen = a
      const taken = a
      const reach = clamp(f.height * MIRROR.reach, faceLit ? FACE_REACH : MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax, faceLit ? FACE_REACH : 0))
      const aw = Math.max(2, Math.ceil((m.width + 2 * reach) * AROUND_SCALE))
      const ah = Math.max(2, Math.ceil((m.height + 2 * reach) * AROUND_SCALE))
      const now = performance.now()
      if (refresh || (f.live && repaint) || a.w !== aw || a.h !== ah || a.reach !== reach) a.due = true
      if (a.due && a.w && v.around === 'moving' && !f.live) {
        // What surrounds it is still changing (see `around` on GlassView): the picture it has is
        // kept until that rests, and the one who said so says when.
      } else if (a.due && a.w && busy && !f.live && now - a.at < AROUND_WAIT) {
        // It waits for all to be still (see AROUND_WAIT): the picture it has is kept meanwhile.
        a.busy = true
      } else if (a.due && a.w && now - a.at < AROUND_EVERY) {
        if (!a.timer)
          a.timer = window.setTimeout(
            () => {
              taken.timer = 0
              if (mirrored.get(v) !== taken) return
              v.repaint = true
              wake()
            },
            AROUND_EVERY - (now - a.at),
          )
      } else if (a.due) {
        a.due = false
        if (around.canvas.width !== aw || around.canvas.height !== ah) {
          around.canvas.width = aw
          around.canvas.height = ah
        }
        const c = around.ctx!
        c.setTransform(1, 0, 0, 1, 0, 0)
        c.clearRect(0, 0, aw, ah)
        c.setTransform(AROUND_SCALE, 0, 0, AROUND_SCALE, reach * AROUND_SCALE, reach * AROUND_SCALE)
        f.paint(c, reach)
        picture = a
        // A picture of the same place that shows something new does not take the old one's place
        // at once (MIRROR.fade). One taken during a fade is where that fade now ends: the rim
        // goes on from what it shows on this frame. `live` glass takes one picture after another,
        // and goes from each to the next at an even pace, in the time between two.
        if (a.since && now - a.since >= a.over) settle(a)
        const over = Math.max(0, f.live ? Math.min(MIRROR.fade, AROUND_EVERY) : MIRROR.fade)
        const same = a.pic.tex !== null && a.w === aw && a.h === ah && a.reach === reach
        const glanced = over > 0 ? glanceOf(around.canvas) : null
        if (same && glanced && a.glance && unlike(glanced, a.glance) && mixerOf()) {
          begun = true
          a.since = now
          a.over = over
          a.even = !!f.live
          a.dx = ((m.left - a.left) * AROUND_SCALE) / aw
          a.dy = (-(m.top - a.top) * AROUND_SCALE) / ah
        } else if (!same) a.since = 0
        a.glance = glanced
        a.w = aw
        a.h = ah
        a.at = now
        a.left = m.left
        a.top = m.top
        a.reach = reach
        pictured.push(a)
        fresh = false
      }
      // On its way to a new picture: this frame is drawn, and the next one too.
      if (a.since) {
        fresh = false
        const t = (now - a.since) / a.over
        share = t >= 1 ? 1 : a.even ? t : 0.5 - 0.5 * Math.cos(Math.PI * t)
        if (t < 1) turning.add(v)
      }
      set('uAroundBox', (a.left - m.left - a.reach) / unit, (a.top - m.top - a.reach) / unit, a.w / AROUND_SCALE / unit, a.h / AROUND_SCALE / unit)
      set('uAroundScale', AROUND_SCALE * unit)
      set('uReach', reach / unit)
    } else {
      set('uAroundBox', 0, 0, 1, 1)
      set('uAroundScale', 1)
      set('uReach', 0)
    }
    set('uTextured', r ? 1 : 0)
    set('uRefract', r?.refract ?? 0)
    set('uMag', r?.magnify ?? 0)
    set('uDisp', r?.dispersion ?? 0)
    set('uBlurCenter', r?.blurCenter ?? 0)
    set('uBlurEdge', r?.blurEdge ?? 0)
    // Blur level follows screen density (reference: 2.27 device px per design unit).
    set('uBlurShift', Math.log2(Math.max((unit * dpr) / 2.27, 1e-3)))
    set('uFrost', r?.frost ?? 0)
    set('uBackSkip', skip)
    set('uFrostBlur', Math.max(0, r?.blur ?? 0) / unit)
    set('uFrostMix', clamp(r?.blurMix ?? 1))
    // Radial bend: a share of the viewport per axis, as the SVG card's map was.
    // (The window's size is asked for only by a bend that has one: on a phone the browser lays the page out to answer.)
    const radial = Math.max(0, r?.radial ?? 0)
    set('uRadial', radial && (radial * window.innerWidth) / unit, radial && (radial * window.innerHeight) / unit)
    // Bezel bend: the bevel's width and the pull at the edge, in design units.
    const bezel = r?.bezel && r.bezel.depth > 0 ? r.bezel : undefined
    set('uBezel', bezel ? bezel.depth / unit : 0, bezel ? bezel.bend / unit : 0, bezel ? clamp(bezel.zoom ?? 1, 0.25, 8) : 1, bezel ? Math.max(0, bezel.split ?? 0) : 0)
    set('uBezelShine', bezel ? clamp(bezel.shine ?? 0) : 0)
    const face = m.face
    if (face || r?.tab || m.frame) {
      const frame = m.frame
      set('uFrame', frame?.shine ?? 0, frame?.sheen ?? 0, frame?.hairline ?? 0, frame?.hairlineCap ?? 0)
      set('uFrameOn', clamp(frame?.body ?? 0), frame ? 1 : 0)
      set('uTab', r?.tab?.lift ?? 0, r?.tab?.size ?? 0, r?.tab?.zoom ?? 1, r?.tab?.dark ? 1 : 0)
      set('uFace', face?.lift ?? 0, face?.gain ?? 0, face?.curve ?? 0, face?.saturation ?? 0)
      set('uFaceBend', face?.bezel ?? 0, face?.pull ?? 0, clamp(face?.dim ?? 0), face?.gamma ?? 1)
      set('uFaceLight', face?.shine ?? 0, face?.sheen ?? 0, face?.hairline ?? 0, face?.hairlineCap ?? 0)
      set('uFaceMore', clamp(face?.share ?? 1), Math.max(0, face?.frost ?? r?.blur ?? 0) / unit, Math.max(1, face?.spread ?? 3) / unit)
      const dye = face?.tint
      set('uFaceTint', dye?.color[0] ?? 0, dye?.color[1] ?? 0, dye?.color[2] ?? 0, clamp(dye?.alpha ?? 0))
      set('uFaceMade', face?.split ?? 0, face?.squircle ? 1 : clamp(frame?.body ?? 0))
      set('uFaceAim', face?.kitLight !== undefined ? -1 : (face?.follow ?? 0) * aimOf(m).mix)
      set('uFaceCast', face?.shadow.y ?? 0, face?.shadow.sigma ?? 1, face?.shadow.alpha ?? 0, r?.tab?.px ?? 1)
    }
    set('uCssPx', 1 / unit)
    set('uSize', devW, devH)
    set('uRoom', Math.max(0, m.room?.x ?? 0) * dpr, Math.max(0, m.room?.top ?? 0) * dpr)
    set('uUnit', unit * dpr)
    set('uDevicePx', 1 / (unit * dpr))
    set('uCenter', m.cx / unit, m.cy / unit)
    set('uHalf', Math.max(m.hx / unit, 0.5), Math.max(m.hy / unit, 0.5))
    const radius = Math.max(0, Math.min(m.radius, m.hx - 0.5, m.hy - 0.5) / unit)
    set('uRadius', radius)
    // (A bezel turns its way in round corners at least as round as it is wide.)
    const band = r ? (bezel ? bezel.depth / unit : (m.band ?? 0)) : 0
    set('uBand', band)
    const field = (corner: number) => Math.min(Math.max(corner, band), Math.max(0, (Math.min(m.hx, m.hy) - 0.5) / unit))
    set('uFieldRadius', field(radius))
    // Each corner's own radius, where the lens gives one; the body's radius in all four otherwise.
    const [tl, tr, br, bl] = m.corners ? m.corners.map((corner) => Math.max(0, Math.min(corner, m.hx - 0.5, m.hy - 0.5) / unit)) : [radius, radius, radius, radius]
    set('uCorners', tl, tr, br, bl)
    set('uFieldCorners', field(tl), field(tr), field(br), field(bl))
    set('uBodyX', m.bodyX / unit)
    set('uDrop', (m.droplet?.x ?? 0) / unit, (m.droplet?.r ?? 0) / unit, (m.droplet?.k ?? 0) / unit)
    const drops = m.droplets
    const dropCount = drops ? Math.min(DROP_NAMES.length, drops.length) : 0
    set('uDropCount', dropCount)
    for (let i = 0; i < dropCount; i++) set(DROP_NAMES[i], drops![i].x / unit, drops![i].y / unit, drops![i].r / unit, drops![i].k / unit)
    const blob = m.blob
    set('uBlob', (blob?.x ?? 0) / unit, (blob?.y ?? 0) / unit, (blob?.hx ?? 0) / unit, (blob?.hy ?? 0) / unit)
    set('uBlobShape', (blob?.r ?? 0) / unit, (blob?.k ?? 0) / unit)
    set('uBlobNeck', (blob?.neck?.x ?? 0) / unit, (blob?.neck?.w ?? 0) / unit)
    set('uBlobFade', blob?.fade?.amount ?? 0, blob?.fade?.reach ?? 0.5)
    const mat = blob?.material
    set('uBlobMat', clamp(mat?.frost ?? 0), Math.max(0, mat?.blur ?? 0) / unit, Math.max(0.05, mat?.bendCurve ?? 1.6), 0.35 * Math.max(0.05, mat?.bendDepth ?? 1))
    set('uBlobLine', Math.max(0, mat?.borderWidth ?? 0) / unit, clamp(mat?.borderAlpha ?? 0), mat ? 1 : 0, clamp(mat?.borderShade ?? 1))
    // (Without a colour or a saturation of its own, the blob's glass has the body's.)
    const look = mat?.color ?? m.color
    set('uBlobLook', look[0], look[1], look[2], Math.max(0, mat?.saturation ?? m.tune?.saturation ?? 1))
    set('uBevel', Math.max(m.bevel, 2))
    const k = m.tune ?? {}
    set('uRim', 0.55 * m.strength * (k.rim ?? 1))
    set('uCaustic', 0.08 * m.strength * (k.caustic ?? 1))
    set('uInner', 0.1 * m.strength * (k.inner ?? 1))
    set('uTopRefl', 0.3 * m.strength * (k.reflection ?? 1))
    set('uTopBase', 0.02 * m.strength * (k.reflection ?? 1))
    set('uRimWidth', Math.max(0.05, k.rimWidth ?? 1))
    set('uFresnel', 0.02 * (k.fresnel ?? 1))
    // The band is as deep as a share of the glass's shorter half, and of its reach on glass taller than that.
    const reached = m.reflection ? clamp(m.reflection.height * MIRROR.reach, MIRROR.reachMin, Math.max(MIRROR.reachMin, MIRROR.reachMax)) : 0
    const deep = (Math.max(0.01, MIRROR.depth) * Math.max(1, Math.min(m.hx, m.hy, reached || Infinity))) / unit
    set('uMirror', clamp(MIRROR.line) * mirror, MIRROR.band * mirror, deep, clamp(MIRROR.dim))
    set('uSoft', (Math.max(0, MIRROR.soft) * reached) / unit)
    const shares = Math.max(MIRROR.near + MIRROR.mid + MIRROR.far, 1e-3)
    set('uSeen', MIRROR.near / shares, MIRROR.mid / shares, MIRROR.far / shares, Math.max(0, MIRROR.gain))
    // The far side of the rim light takes the surroundings' colour on clear glass only.
    set('uBounce', Math.max(0, MIRROR.bounce), clamp(MIRROR.tint) * clear)
    set('uFall', Math.max(0.05, MIRROR.fall))
    set('uUnder', Math.max(0, MIRROR.under), Math.max(MIRROR.under + 1e-3, MIRROR.underFull))
    set('uBendCurve', Math.max(0.05, k.bendCurve ?? 1.6))
    set('uEdgeBand', 0.35 * Math.max(0.05, k.bendDepth ?? 1))
    set('uSaturation', Math.max(0, k.saturation ?? 1))
    set('uFrostEdge', Math.max(0.05, k.frostEdge ?? 1))
    set('uShadow', m.shadow * m.strength)
    set('uShadowSoft', m.shadowSoftness)
    set('uShadowOffset', m.shadowOffset)
    set('uShadowFlush', m.shadowFlush ? 1 : 0)
    set('uSurface', ...m.surface)
    set('uColor', ...m.color)
    set('uEdgeClear', m.edgeClear)
    set('uBorder', ...(m.border ?? m.color))
    // Under an outline the border line is as much wider as the outline covers of it.
    const outlined = m.outline && m.outline.alpha > 0 ? Math.max(0, m.outline.width) : 0
    set('uBorderWidth', m.border ? (Math.max(0, m.borderWidth ?? 1) + outlined) / unit : 0)
    set('uOutline', ...(m.outline?.color ?? m.color), outlined ? clamp(m.outline!.alpha) : 0)
    set('uOutlineWidth', outlined / unit)
    set('uBorderAlpha', clamp(m.borderAlpha ?? 1))
    const { aim, mix: lightMix } = aimOf(m)
    set('uLightDir', Math.cos(aim), Math.sin(aim))
    set('uLightMix', lightMix)
    const glow = m.glow ?? flashOf(v)
    set('uGlow', (glow?.x ?? 0) / unit, (glow?.y ?? 0) / unit, (glow?.r ?? 0) / unit, Math.max(0, glow?.amount ?? 0))
    set('uGlowHalo', glow?.halo ? (glow.halo.around === 'blob' && blob ? 2 : 1) : 0, clamp(glow?.halo?.amount ?? 0))
    set('uGlowBlob', clamp(glow?.blob ?? 1))
    // Pointer light: what the pointer is doing to this glass is worked out here, where the
    // glass's place on screen is fresh; the light itself is advanced once a frame (stepLight).
    let lit = lights.get(v)
    // A glass that continues another takes that one's light (see `lightOf`), measured from here.
    const shared = m.lightOf && m.lightOf !== v ? lights.get(m.lightOf) : undefined
    if (lit) lit.lent = !!shared
    if (shared) {
      lit = { ...shared, x: shared.x + shared.sx - shared.bodyX - m.screenX, y: shared.y + shared.sy - m.screenY }
    } else if (LIGHT.on && m.pointerLight !== false) {
      if (!lit) {
        const host = hostOf(v)
        lit = { glow: { x: 0, v: 0 }, x: 0, y: 0, press: false, key: false, free: !!host && getComputedStyle(host).pointerEvents === 'none', sx: 0, sy: 0, hx: 0, hy: 0, bodyX: 0, blob: null, onBlob: false, lent: false }
        lights.set(v, lit)
      }
      lit.sx = m.screenX + m.bodyX
      lit.sy = m.screenY
      lit.hx = m.hx
      lit.hy = m.hy
      lit.bodyX = m.bodyX
      lit.blob = blob ? { x: blob.x, y: blob.y, hx: blob.hx, hy: blob.hy } : null
      // A held pointer lights the glass it is on, or comes onto (a lens arriving under it), until it lets go.
      // The light stays at the point of the glass it began at: it does not follow the pointer.
      const press = lit.press || (beam.id !== -1 && under(v, lit) && innermost(v))
      if (press !== lit.press) {
        relit = true
        if (press) {
          lit.x = beam.x - m.screenX
          lit.y = beam.y - m.screenY
          lit.onBlob = onBlob(lit) && (Math.abs(beam.x - lit.sx) > lit.hx || Math.abs(beam.y - lit.sy) > lit.hy)
        }
      }
      lit.press = press
    }
    const light = lit ? shineOf(lit, m) : null
    if (light) set('uLight', light[0] / unit, light[1] / unit, light[2] / unit, light[3])
    else set('uLight', 0, 0, 1, 0)
    // The glass it melts into (COHESION), as its shader takes them (see uNear in FRAGMENT).
    const near = v.button === true && COHESION.on ? nears.get(v) : undefined
    const count = near ? Math.min(NEAR, near.length / NEAR_VALUES) : 0
    set('uNearCount', count)
    if (count) set('uNearFade', Math.max(0.01, COHESION.lightFade))
    for (let i = 0; i < count; i++) {
      const names = NEAR_NAMES[i]
      for (let j = 0; j < names.length; j++) {
        const at = i * NEAR_VALUES + j * 4
        set(names[j], near![at], near![at + 1], near![at + 2], near![at + 3])
      }
      set(NEAR_PAIR[i], near![i * NEAR_VALUES + NEAR_VALUES - 2], near![i * NEAR_VALUES + NEAR_VALUES - 1])
    }
    // (No uniform: it is here to be compared. A frame that shows more of the canvas than the last one is drawn.)
    for (const b of m.shows ?? []) set('uShows', b.x, b.y, b.w, b.h)
    // The same layers and the same uniforms as the frame on the canvas: nothing to draw.
    if (fresh && on.sent.length === sent.length && sent.every((value, i) => value === on.sent[i])) return
    // (Only a face that is all of the glass: laid over the lens's own, that one has a frost to work out as well.)
    on.still = !layers && m.face && m.face.bezel > 0 && (m.face.share ?? 1) >= 1 && !((r?.tab?.lift ?? 0) > 0) && steady(on.sent) ? on.still + 1 : 0
    on.sent = sent.slice()
    on.clear = false
    const at = place(devW, devH)
    // What lies beneath, what rides on top and what surrounds the glass: the pictures taken on
    // this frame are uploaded, the others are the ones this view already has.
    gl.activeTexture(gl.TEXTURE0)
    const levels = !!r && !sharp(m, dpr, count)
    if (p && layers) p.held = upload(p.back, layers.back.canvas, true, part, levels, m.face ? strips.face : strips.clear)
    else gl.bindTexture(gl.TEXTURE_2D, p?.back.tex ?? blank.back)
    if (p?.back.tex) {
      if (levels && !layers && !p.levels) {
        gl.generateMipmap(gl.TEXTURE_2D)
        on.still = 0
      }
      if (levels || layers) p.levels = levels
    }
    gl.activeTexture(gl.TEXTURE1)
    if (p && layers?.front && onTop) upload(p.front, layers.front.canvas, false)
    else gl.bindTexture(gl.TEXTURE_2D, (fronted && p?.front.tex) || blank.front)
    // A new picture of the surroundings that shows what the last one did takes its place; one
    // that shows something new is mixed into what the glass reads, a little more on every frame.
    if (picture && begun) {
      // What the glass read until now is where the fade starts from.
      ;[picture.pic, picture.was] = [picture.was, picture.pic]
      gl.activeTexture(gl.TEXTURE5)
      upload(picture.next, around.canvas, true)
    } else if (picture) {
      gl.activeTexture(picture.since ? gl.TEXTURE5 : gl.TEXTURE2)
      upload(picture.since ? picture.next : picture.pic, around.canvas, true)
    }
    if (seen?.since) {
      if (share >= 1) settle(seen)
      else mix(seen, share)
    }
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, seen?.pic.tex || blank.back)
    // The frost's own pass (FROST_PASS): on large, softly frosted glass the frost is drawn first,
    // into a smaller picture that the glass then reads.
    const texel = passOf(m, dpr)
    const fw = texel ? Math.ceil(devW / texel) + 1 : 0
    const fh = texel ? Math.ceil(devH / texel) + 1 : 0
    const passes = texel > 0 && frostRoom(fw, fh)
    const into = pick(needOf(m, count > 0, passes))
    // Not one program can be made: as without WebGL2, for good. (Unless the context has just been lost, and nobody has been told yet.)
    if (!into) return giveUp(gl.isContextLost() ? undefined : null)
    use(into)
    send(into)
    // Its frost, where it has kept it (KEEP), or has begun to. What was kept of another frost is of no use now.
    const past = keeps.get(v)
    if (past && !on.still) past.colours = 0
    const hold = on.still >= KEEP.after && into.keptAt ? keepOf(v, m, dpr, devW, devH, count) : undefined
    const has = hold?.colours === 3
    // (The program may still be set to read what was kept, from the last glass that did: what follows works the frost out.)
    if (into.reads && !has) {
      gl.uniform3f(into.keptAt, 0, 0, 0)
      into.reads = false
    }
    if (passes && !has) {
      const sx = 1 / (texel * frostPic.w)
      const sy = 1 / (texel * frostPic.h)
      // The picture is not bound while it is drawn into.
      gl.activeTexture(gl.TEXTURE3)
      gl.bindTexture(gl.TEXTURE_2D, blank.front)
      gl.bindFramebuffer(gl.FRAMEBUFFER, frostPic.fbo)
      // Nothing of what it held is kept: a GPU that draws in tiles need not load it back.
      gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR_ATTACHMENT0])
      gl.viewport(0, 0, fw, fh)
      gl.uniform4f(into.frostPassAt, 1, texel, sx, sy)
      gl.uniform2f(into.origin, 0, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.bindTexture(gl.TEXTURE_2D, frostPic.tex)
      gl.uniform4f(into.frostPassAt, 2, texel, sx, sy)
      into.frostPassHeld = 2
    } else if (into.frostPassHeld) {
      gl.uniform4f(into.frostPassAt, 0, 1, 0, 0)
      into.frostPassHeld = 0
    }
    if (hold && !has) {
      // One more of its colours is written down. (The picture is not bound while it is drawn into.)
      gl.activeTexture(gl.TEXTURE6)
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, noFrost)
      gl.bindFramebuffer(gl.FRAMEBUFFER, keepFbo)
      // (Not told that nothing of it is needed, as the frost's own pass is: that is taken to mean all three.)
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, hold.tex, 0, hold.colours++)
      gl.viewport(-hold.x, -hold.y, devW, devH)
      gl.uniform3f(into.keptAt, hold.colours, hold.x, hold.y)
      gl.uniform2f(into.origin, -hold.x, -hold.y)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      into.reads = true
    }
    if (has || into.reads) {
      if (has) {
        gl.activeTexture(gl.TEXTURE6)
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, hold.tex)
      }
      gl.uniform3f(into.keptAt, has ? 4 : 0, hold?.x ?? 0, hold?.y ?? 0)
      into.reads = has
    }
    // Only where this frame is anything but empty (see `shownOf`), and of that only what shows (`shows`): the rest of the canvas is cleared.
    // (And never past its own place on the sheet: a GPU that draws in tiles loads and stores the others for nothing.)
    const all = shownOf(m, dpr, devW, devH, count, !!glow?.halo) ?? { x: 0, y: 0, w: devW, h: devH }
    const only = m.shows ? partsOf(m.shows, all, dpr) : [all]
    gl.uniform2f(into.origin, at.x, at.y)
    gl.viewport(at.x, at.y, devW, devH)
    gl.enable(gl.SCISSOR_TEST)
    for (const o of only) {
      gl.scissor(at.x + o.x, at.y + devH - o.y - o.h, o.w, o.h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    gl.disable(gl.SCISSOR_TEST)
    into.warm = true
    placed.push({ v, ...at, w: devW, h: devH, only })
    ;(v.canvas as GlassCanvas).settle = copyOut
    v.drawn?.()
  }
  const broken = new WeakSet<GlassView>()
  /**
   * Draws a glass, and lets an error in it stop none of the others: they share one frame. It is
   * said once a glass, and that glass stays as it was last drawn. The canvases they all paint
   * through are made anew, as one may hold a picture that no one may read any more (`canRead`).
   */
  const drawn = (...of: Parameters<typeof draw>) => {
    try {
      draw(...of)
    } catch (error) {
      if (!broken.has(of[0])) console.error('[liquid-glass] a glass could not be drawn', error)
      broken.add(of[0])
      const gone = [strips.clear.canvas, strips.face.canvas, around.canvas, glance]
      for (const l of layersOf.values()) for (const o of [l.back, l.front]) if (o) gone.push(o.canvas)
      for (const it of gone) it.width = it.height = 0
      strips.clear = layer()
      strips.face = layer()
      around = layer()
      glance = document.createElement('canvas')
      glanceCtx = glance.getContext('2d', { willReadFrequently: true })
      layersOf.clear()
    }
  }

  /** Motion handed over from outside (see `drive` on GlassEngine): stepped first on every frame, until it rests. */
  const drivers = new Set<(dt: number) => boolean>()
  const stepDrivers = (dt: number) => {
    let moving = false
    for (const step of [...drivers]) {
      if (step(dt)) moving = true
      else drivers.delete(step)
    }
    return moving
  }
  // Without the engine (its context is lost) that motion goes on, on frames of its own: nothing
  // draws, but the hosts still have to get where they were going.
  let coasting = false
  let coastedAt = 0
  const coast = (now: number) => {
    const dt = coastedAt ? Math.min((now - coastedAt) / 1000, 1 / 30) : 1 / 60
    coastedAt = now
    coasting = stepDrivers(dt)
    if (coasting) requestAnimationFrame(coast)
    else coastedAt = 0
  }
  const startCoast = () => {
    if (coasting || !drivers.size) return
    coasting = true
    requestAnimationFrame(coast)
  }

  let raf = 0
  let last = 0
  const frame = (now: number) => {
    raf = 0
    if (dead) return
    // A program that glass in sight waits for has finished compiling since the last frame. (Before
    // any glass is drawn: its pixel lands where the first of them does. What only glass out of
    // sight waits for has its turn later: see `follow`.)
    for (const v of early.keys()) {
      const p = v.visible ? awaited(needFor(v)) : undefined
      if (p?.ready === undefined && p && finished(p)) warm(p)
    }
    released.clear()
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    const still = reduced.matches
    const target = pointer.active && !still ? 1 : 0
    const before = pointer.mix
    pointer.mix += (target - pointer.mix) * Math.min(1, dt * 6)
    if (Math.abs(pointer.mix - target) < 0.002) pointer.mix = target
    const relight = pointer.moved || pointer.mix !== before
    const slid = pointer.slid
    pointer.moved = pointer.slid = false
    let running = pointer.mix !== target
    busy = ranLast || running
    // Motion from outside the engine first: the glass it moves is measured and drawn after it, on this frame.
    if (stepDrivers(dt)) running = busy = true
    // Buttons melt into each other (COHESION): they are drawn after the rest, once every one has
    // been measured, so each melts into the others as they are on this frame.
    const melting = COHESION.on
    if (!melting && nears.size) {
      for (const v of nears.keys()) {
        v.near = undefined
        v.dirty = true
      }
      nears.clear()
    }
    const due: { v: GlassView; refresh: boolean; repaint: boolean; kept: boolean; lightOnly: boolean }[] = []
    /** A picture of the surroundings was asked for on this frame (`around`), and other glass waits for the next frame to ask for its own. */
    let walked = false
    let waiting = false
    let regroup = meltsChanged
    meltsChanged = false
    for (const v of views) {
      if (early.size && waits(v, now)) {
        if (v.visible) waiting = true
        continue
      }
      const stepped = v.step(dt, still)
      // After the view's own springs: its `grow` is this frame's.
      const pulled = stepPull(v, dt, still)
      const moving = stepped || pulled
      // (Both lights of a press: what a surface takes, and a button's flash.)
      const lit = stepLight(v, dt, still)
      const flashing = stepFlash(v, dt, still)
      const glowing = lit || flashing
      if (moving || glowing) running = busy = true
      const melts = melting && v.button === true
      if (melts && v.visible !== shownButtons.has(v)) regroup = true
      // Its picture of the surroundings is on its way to the next (MIRROR.fade): it is drawn on
      // this frame too, and puts itself back for as long as that lasts. (Glass out of sight is
      // not drawn: its fade is over by the time it is seen again.)
      let fading = turning.delete(v)
      if (!v.visible) continue
      const again = v.repaint === true
      // What surrounds it has changed (`around`): its picture of that is due, and the glass is
      // drawn for it as for a fade, with the layers it has. Glass that mirrors nothing has none.
      // One such picture a frame: each is a walk of the page around the glass, and the glasses
      // told on one frame (the buttons beside one list) take theirs a frame apart, which in a
      // fade of MIRROR.fade does not show; all on one frame made that frame late.
      if (v.around === 'changed') {
        const a = mirrored.get(v)
        if (a && walked) waiting = true
        else {
          v.around = undefined
          if (a) walked = fading = a.due = true
        }
      }
      const spared = slid && !relight && untouched(v)
      const light = relight || (slid && !spared)
      // (A button is measured against the others all the same: one of them may have been moved.)
      if (spared && melts) regroup = true
      if (moving || glowing || v.dirty || again || light || fading) {
        // Nothing but that fade: the page's picture is not read again for it.
        const kept = !(moving || glowing || v.dirty || again || light)
        const refresh = v.dirty
        v.dirty = false
        v.repaint = false
        // Only the light moved: the layers are as they were, so they are not painted again.
        const lightOnly = !(moving || glowing || refresh || again)
        if (melts) due.push({ v, refresh, repaint: moving || refresh || again, kept, lightOnly })
        else drawn(v, refresh, moving || refresh || again, undefined, kept, lightOnly)
        // (No program could be made: the engine has given up, and every host has its plain look back.)
        if (dead) return
      }
    }
    if (melting && (due.length || regroup)) {
      const lensOf = new Map<GlassView, GlassLens | null>()
      for (const d of due) lensOf.set(d.v, d.v.lens(d.refresh))
      const { changed, regrouped } = cohere(lensOf)
      // A button whose neighbours moved is drawn again too; one that melts into other glass now (or
      // no longer) paints what lies behind it again, leaving that glass out (or taking it back in).
      for (const d of due) drawn(d.v, d.refresh, d.repaint || regrouped.has(d.v), lensOf.get(d.v), d.kept, d.lightOnly && !changed.has(d.v) && !regrouped.has(d.v))
      for (const v of changed) if (v.visible && !early.has(v) && !due.some((d) => d.v === v)) drawn(v, false, regrouped.has(v), lensOf.get(v))
    }
    endSheet(running)
    // A view may have woken the engine during this frame (a popup that has just gone back in
    // does): the next frame is then already asked for, and asking again would start a second
    // loop beside this one, for as long as anything on the page moves.
    // A draw found the pointer on (or off) some glass: its light starts on the next frame.
    if (relit) running = true
    relit = false
    // Pictures of the surroundings that waited while something moved or was lit (or were taken
    // then, having waited as long as they may) are taken once all is still, at once: the glass
    // that takes one is drawn again on the next frame.
    if (running) for (const a of pictured) a.busy = true
    pictured.length = 0
    ranLast = running
    if (running) wake()
    else {
      if (!raf) last = 0
      let again = false
      for (const [v, a] of mirrored) {
        if (!a.busy) continue
        a.busy = false
        a.due = true
        a.at = 0
        v.repaint = true
        again = true
      }
      if (again) wake()
    }
    // A fade of the surroundings asks for the next frame and for nothing else: it is no motion on
    // the page, and no picture waits for it to end.
    if (turning.size || waiting) wake()
    if (!raf) tidyLater()
    // The glass that everything else waited for has been let go, or has gone out of sight.
    const holds = early.size > 0 && holding()
    if (held && !holds) follow()
    held = holds
  }
  const wake = () => {
    if (!raf && !dead) raf = requestAnimationFrame(frame)
  }
  const invalidateAll = () => {
    for (const v of views) v.dirty = true
    wake()
  }

  // A box that scrolls within a rim's reach changes what that rim mirrors, under the glass or
  // beside it (a column of slides next to a button), and tells the glass nothing. So the engine
  // listens for every glass that mirrors, whatever it is made of. No picture of the surroundings
  // is taken while the box scrolls, not even one the glass asks for itself (a dot chosen in it):
  // once no scroll has been heard for AROUND_REST the box has come to rest, and every glass
  // beside it takes its picture again, one for the whole scroll (see `around` on GlassView). A
  // box is measured against the glass once, on the first scroll of a run; after that a scroll
  // costs nothing. A page that scrolls takes the glass and its surroundings along, and a box
  // with the glass inside it is its owner's to follow: neither is heard here.
  const AROUND_REST = 120
  const scrolling = { at: 0, timer: 0, boxes: new Set<Element>(), beside: new Set<GlassView>() }
  const rested = () => {
    const left = AROUND_REST - (performance.now() - scrolling.at)
    if (left > 1) {
      scrolling.timer = window.setTimeout(rested, left)
      return
    }
    scrolling.timer = 0
    scrolling.boxes.clear()
    let any = false
    for (const v of scrolling.beside) {
      if (!views.has(v)) continue
      v.around = 'changed'
      any = true
    }
    scrolling.beside.clear()
    if (any) wake()
  }
  window.addEventListener(
    'scroll',
    (e) => {
      const box = e.target instanceof Element ? e.target : null
      if (!box || !mirrored.size) return
      if (!scrolling.boxes.has(box)) {
        scrolling.boxes.add(box)
        let b: DOMRect | undefined
        for (const [v, a] of mirrored) {
          if (!v.visible || !a.w || scrolling.beside.has(v) || box.contains(v.canvas)) continue
          b ??= box.getBoundingClientRect()
          const c = v.canvas.getBoundingClientRect()
          if (!(b.right > c.left - a.reach && b.left < c.right + a.reach && b.bottom > c.top - a.reach && b.top < c.bottom + a.reach)) continue
          scrolling.beside.add(v)
          v.around = 'moving'
        }
      }
      // (The event's own time; the wait runs for the boxes too, so that each is measured again on its next run.)
      scrolling.at = e.timeStamp
      if (!scrolling.timer) scrolling.timer = window.setTimeout(rested, AROUND_REST)
    },
    { passive: true, capture: true },
  )

  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.pointerType !== 'mouse') return
      pointer.x = e.clientX
      pointer.y = e.clientY
      pointer.active = true
      pointer.moved = true
      wake()
    },
    { passive: true },
  )
  document.documentElement.addEventListener('pointerleave', () => {
    pointer.active = false
    pointer.moved = true
    wake()
  })
  // Pull (PULL): a press holds the innermost glass under it that asks to be pulled, and it is
  // followed over the whole window until it lets go.
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!PULL.on || e.button !== 0 || reduced.matches || !(e.target instanceof Node) || HANDED_ON.has(e)) return
      let held: GlassView | null = null
      let heldHost: HTMLElement | null = null
      for (const v of views) {
        const host = hostOf(v)
        if (v.pull !== true || !host || !host.contains(e.target) || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue
        if (pulls.get(v)?.by) return
        if (!heldHost || heldHost.contains(host)) {
          held = v
          heldHost = host
        }
      }
      if (!held || !heldHost) return
      const p = pulledOf(held)
      // The host's own translate is read while the pull's is off it.
      if (!p.moved) {
        const own = getComputedStyle(heldHost).translate
        p.own = !own || own === 'none' ? null : own.split(' ')
      }
      const at = restOf(heldHost, p)
      p.by = { id: e.pointerId, x: e.clientX, y: e.clientY, nowX: e.clientX, nowY: e.clientY, cx: at.x, cy: at.y, lastX: at.x, lastY: at.y, size: Math.max(heldHost.offsetWidth, heldHost.offsetHeight) }
      p.driftX = p.driftY = 0
      held.held = true
      wake()
    },
    { passive: true, capture: true },
  )
  window.addEventListener(
    'pointermove',
    (e) => {
      for (const p of pulls.values()) {
        if (p.by?.id !== e.pointerId) continue
        p.by.nowX = e.clientX
        p.by.nowY = e.clientY
        wake()
      }
    },
    { passive: true, capture: true },
  )
  const unhold = (e: PointerEvent) => {
    for (const [v, p] of pulls) {
      if (p.by?.id !== e.pointerId) continue
      letGo(v, p)
      wake()
    }
  }
  window.addEventListener('pointerup', unhold, { passive: true, capture: true })
  window.addEventListener('pointercancel', unhold, { passive: true, capture: true })
  // Pointer light (LIGHT): where the lighting pointer is, what it is over and whether it is held.
  // Which glass that lights is decided when each glass is drawn, so every change asks for a frame.
  const lightMoved = () => {
    pointer.moved = true
    wake()
  }
  window.addEventListener(
    'pointermove',
    (e) => {
      // Only the held pointer counts (a lens may come under it): one that moves over the page without pressing asks for nothing.
      if (!LIGHT.on || e.pointerId !== beam.id) return
      beam.x = e.clientX
      beam.y = e.clientY
      beam.over = e.target
      pointer.slid = true
      wake()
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
      lightMoved()
    },
    { passive: true, capture: true },
  )
  const lift = (e: PointerEvent) => {
    if (e.pointerId !== beam.id) return
    beam.id = -1
    // (Read only while it is held: an element that leaves the page is not kept for it.)
    beam.over = null
    for (const s of lights.values()) s.press = false
    lightMoved()
  }
  window.addEventListener('pointerup', lift, { passive: true, capture: true })
  window.addEventListener('pointercancel', lift, { passive: true, capture: true })
  // A button's flash (GLOW): a press lights the innermost button under it where it lands, and
  // holds it until that pointer lets go; Space or Enter lights the focused button's centre.
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || HANDED_ON.has(e) || !(e.target instanceof Node)) return
      // A choice pressed inside a surface lights that surface around it.
      const choice = e.target instanceof Element ? e.target.closest<HTMLElement>(CHOICES) : null
      const chosen = choice && !choice.matches('[data-disabled], [aria-disabled="true"]') ? choice : null
      let hit: GlassView | null = null
      let hitHost: HTMLElement | null = null
      for (const v of views) {
        const host = hostOf(v)
        if (!host || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue
        const button = v.button === true || !!v.flash
        if (button ? !(v.pressArea ?? host).contains(e.target) : !chosen || v.choices === false || !v.visible || !host.contains(chosen)) continue
        if (!hitHost || hitHost.contains(host)) {
          hit = v
          hitHost = host
        }
      }
      const f = hit && flash(hit, e.clientX, e.clientY, hit.button === true || hit.flash ? undefined : (chosen ?? undefined))
      if (f) f.by = e.pointerId
    },
    { passive: true, capture: true },
  )
  const unflash = (e: PointerEvent) => {
    for (const f of flashes.values()) {
      if (f.by !== e.pointerId) continue
      f.by = -1
      wake()
    }
  }
  window.addEventListener('pointerup', unflash, { passive: true, capture: true })
  window.addEventListener('pointercancel', unflash, { passive: true, capture: true })
  const flashKey = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    const down = e.type === 'keydown'
    if (down && e.repeat) return
    if (!down) {
      for (const f of flashes.values()) f.key = false
      return wake()
    }
    const focused = document.activeElement
    if (!focused) return
    // On a surface, the key chooses the focused choice: the light starts at its middle.
    const choice = focused.closest<HTMLElement>(CHOICES)
    const chosen = choice && !choice.matches('[data-disabled], [aria-disabled="true"]') ? choice : null
    let surface: GlassView | null = null
    let surfaceHost: HTMLElement | null = null
    for (const v of views) {
      const host = hostOf(v)
      if (!host || host.matches(':disabled, [data-disabled], [aria-disabled="true"]')) continue
      if (v.button === true) {
        if (!focused.contains(v.canvas)) continue
        const f = flash(v)
        if (f) f.key = true
      } else if (chosen && v.choices !== false && v.visible && host.contains(chosen) && (!surfaceHost || surfaceHost.contains(host))) {
        surface = v
        surfaceHost = host
      }
    }
    if (surface && chosen) {
      const r = chosen.getBoundingClientRect()
      const f = flash(surface, r.left + r.width / 2, r.top + r.height / 2, chosen)
      if (f) f.key = true
    }
    wake()
  }
  window.addEventListener('keydown', flashKey, true)
  window.addEventListener('keyup', flashKey, true)
  window.addEventListener(
    'focusout',
    () => {
      for (const f of flashes.values()) f.key = false
      wake()
    },
    true,
  )
  // Space or Enter on the focused control lights the middle of its glass while the key is down.
  const key = (e: KeyboardEvent) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    const down = e.type === 'keydown'
    if (down && (!LIGHT.on || e.repeat)) return
    const focused = document.activeElement
    for (const [v, s] of lights) {
      const held = down && !s.free && !!focused && focused.contains(v.canvas)
      if (held && !s.key && !s.press) {
        s.x = s.bodyX
        s.y = 0
      }
      s.key = held
    }
    wake()
  }
  window.addEventListener('keydown', key, true)
  window.addEventListener('keyup', key, true)
  window.addEventListener(
    'focusout',
    () => {
      for (const s of lights.values()) s.key = false
      wake()
    },
    true,
  )
  // Theme switches (class="dark", data-theme, color-scheme) re-read every colour.
  new MutationObserver(invalidateAll).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-theme', 'style'],
  })
  new MutationObserver(invalidateAll).observe(document.body, { attributes: true, attributeFilter: ['data-theme'], subtree: true })
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', invalidateAll)
  // A radial bend scales with the viewport.
  window.addEventListener('resize', invalidateAll, { passive: true })
  /** The canvases glass is drawn on: only the engine draws on them, so they can always be read. */
  const own = new WeakSet<HTMLCanvasElement>()
  const pixel = () => {
    const it = layer()
    it.canvas.width = it.canvas.height = 1
    return it
  }
  let sample = pixel()
  let sampled: WebGLTexture | null = null
  canRead = (canvas) => {
    if (own.has(canvas)) return true
    // One pixel of it on a canvas of its own, which WebGL is then handed: Safari reads back the whole of a canvas it is asked a part of.
    // (On a texture unit nothing else uses, and the one in use is put back: this is asked in the middle of a draw.)
    const unit = gl.getParameter(gl.ACTIVE_TEXTURE) as number
    gl.activeTexture(gl.TEXTURE7)
    if (!sampled) gl.bindTexture(gl.TEXTURE_2D, (sampled = gl.createTexture()))
    try {
      sample.ctx!.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sample.canvas)
      return !gl.isContextLost()
    } catch {
      sample = pixel()
      return false
    } finally {
      gl.activeTexture(unit)
    }
  }
  /** Every glass goes back to its plain CSS look. `after`: what `getGlassEngine` answers from now on (undefined: it makes another). */
  const giveUp = (after: null | undefined) => {
    if (dead) return
    dead = true
    canRead = null
    for (const { v } of placed) delete (v.canvas as GlassCanvas).settle
    placed.length = 0
    for (const v of views) {
      v.lost()
      v.ctx.clearRect(0, 0, v.canvas.width, v.canvas.height)
    }
    // No frame comes after this: the hosts get back what the engine wrote on them.
    for (const [v, p] of pulls) {
      const host = hostOf(v)
      v.held = false
      if (host && p.moved) host.style.translate = ''
      if (host && p.scaled) host.style.scale = ''
    }
    pulls.clear()
    startCoast()
    engine = after
  }
  glCanvas.addEventListener('webglcontextlost', () => giveUp(undefined))

  for (const parts of announced.splice(0)) prepare(parts, true)
  // (Where nothing compiles beside the page, both programs are made with the engine: the second kind of glass on the site would stop it later.)
  if (!beside) prepare([])

  return {
    prepare,
    add: (v) => {
      views.add(v)
      own.add(v.canvas)
      meltsChanged = true
      if (v.parts) {
        prepare(v.parts)
        if (comesWithPage(v)) early.set(v, { since: 0 })
      }
      wake()
    },
    remove: (v) => {
      if ((v.canvas as GlassCanvas).settle) copyOut()
      delete (v.canvas as GlassCanvas).shows
      views.delete(v)
      tidyLater()
      if (early.delete(v)) follow()
      lights.delete(v)
      flashes.delete(v)
      // The glass that melted into it lets go.
      if (v.button === true) {
        meltsChanged = true
        wake()
      }
      nears.delete(v)
      shownButtons.delete(v)
      v.near = undefined
      const pulled = pulls.get(v)
      if (pulled) {
        pulls.delete(v)
        v.held = false
        const host = hostOf(v)
        if (host && pulled.moved) host.style.translate = ''
        if (host && pulled.scaled) host.style.scale = ''
      }
      const a = mirrored.get(v)
      if (a) {
        mirrored.delete(v)
        turning.delete(v)
        clearTimeout(a.timer)
        gl.deleteTexture(a.pic.tex)
        gl.deleteTexture(a.was.tex)
        gl.deleteTexture(a.next.tex)
      }
      unkeep(v)
      const p = painted.get(v)
      if (!p) return
      painted.delete(v)
      gl.deleteTexture(p.back.tex)
      gl.deleteTexture(p.front.tex)
    },
    wake,
    light: (v, how) => {
      // (Not asked whether it takes presses: a button that has just finished its action takes none, and is the one this is for.)
      if (v.button === true || how?.press) flash(v, undefined, undefined, undefined, how?.on, how?.press === true && v.button !== true, how?.brief)
      else flash(v, undefined, undefined, how?.on ?? hostOf(v) ?? undefined, undefined, false, how?.brief)
    },
    lit: (v) => (flashes.get(v)?.glow.x ?? 0) > 0.004 || (lights.get(v)?.glow.x ?? 0) > 0.004,
    drive: (step) => {
      drivers.add(step)
      if (dead) startCoast()
      else wake()
      return () => void drivers.delete(step)
    },
    awaits: (host) => [...early.keys()].some((v) => v.visible && hostOf(v) === host),
    resolveColor,
  }
}

let engine: GlassEngine | null | undefined

/**
 * May this canvas be read? One that an image of another site was drawn into (without CORS) may not,
 * nor may any canvas it is drawn into in turn, and WebGL takes none of them. A page can draw such an
 * image at any time, so it is asked for every picture: of WebGL itself, with one pixel that stays on
 * the GPU. (Reading one back instead costs the whole canvas: 2 to 5 ms for a large one on a fast
 * computer, where this takes 0.1 in Chrome and under 1 in Safari.) Null while there is no engine.
 */
export let canRead: ((canvas: HTMLCanvasElement) => boolean) | null = null

/** Glass that was announced before there was an engine. */
const announced: (readonly GlassPart[])[] = []
/**
 * Glass that needs these parts of the shader may come in later on this page (a dialog that opens, a
 * toast): its program is made ready once the page's own glass has been drawn (see `prepare` on
 * GlassEngine). A page without glass of its own makes the engine for it in an idle moment after it
 * has loaded: what arrives then need not wait for one, nor for its program.
 */
export function announceGlass(...parts: GlassPart[]) {
  if (engine) return engine.prepare(parts, true)
  if (engine === null || announced.some((it) => it.join() === parts.join())) return
  announced.push(parts)
  if (announced.length > 1) return
  const make = () => void (announced.length && getGlassEngine())
  const soon = () => window.setTimeout(() => (typeof requestIdleCallback === 'function' ? requestIdleCallback(make, { timeout: 4000 }) : make()), 1000)
  if (document.readyState === 'complete') soon()
  else window.addEventListener('load', soon, { once: true })
}

/**
 * A glass's canvas. `settle`: it has been drawn on this frame and is not on its canvas yet; calling it puts it there.
 * `shows`: stands for what is on it while a view draws there, another object each time that changes: a
 * picture of the page tells by it whether the glass in it is as it was (`noting` in dom-snapshot.ts).
 */
type GlassCanvas = HTMLCanvasElement & { settle?: () => void; shows?: object }
/** A glass's canvas as this frame has it, for a picture that has the glass in it. */
export const settled = (canvas: HTMLCanvasElement) => {
  ;(canvas as GlassCanvas).settle?.()
  return canvas
}

/** The shared engine (created on first use, client only). `null` = no WebGL2: use the CSS look. */
export function getGlassEngine(): GlassEngine | null {
  if (typeof window === 'undefined') return null
  if (engine === undefined) engine = createEngine()
  return engine
}
