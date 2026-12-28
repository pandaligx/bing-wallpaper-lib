// How a frosted or clear face answers what lies behind it, so what sits on it stays readable.
// Ported from moerat's Liquid Glass (https://github.com/unzoid/liquid-glass, `core/adapt.ts` and
// `measure.frag.glsl` at 918891d, MIT: the notice is in glass-surface.tsx), its numbers as they
// stand. A reading of the page goes in; the face, a little changed, comes out:
//
// - `frosted` over text draws its tone towards the label's opposite and casts a deeper shadow;
//   over flat light it casts a fainter one.
// - `clear` has no tone of its own. Over bright content it takes a dark layer (up to 35%, more over
//   text) under light labels; over a flat light page the labels are dark and it needs none.

import type { GlassFace } from './engine'

/** What lies behind the glass, 0–1 each: its mean light, how much that varies, the bright share, and how much fine detail there is (text). */
export type GlassLevels = { luma: number; contrast: number; bright: number; detail: number }

/** Seconds a reading takes to settle into the glass; how long the page must call for other labels before they change; and how long that takes. */
const SETTLE = { frosted: 0.29, clear: 0.55, hold: 0.35, fade: 0.5 }
/** The dark layer of clear glass, what text with bright strokes adds to it, and its frost over text (a deviation, px). */
const CLEAR = { dim: 0.35, busy: 0.25, frost: 3 }
const SHADOW = { text: 1.5, light: 0.5 }
/** The least a reading must change to be acted on: of any of its shares, of clear glass's layer, and of its frost. */
const STEP = { reading: 0.03, dim: 0.06, frost: 1 }
const GRID = 16
/** The picture is read at most this large (px a side). */
const READ = 384

const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)))
  return t * t * (3 - 2 * t)
}
const busyOf = (levels: GlassLevels) => smooth(0.1, 0.4, levels.detail)

let reader: CanvasRenderingContext2D | null | undefined
/** Reads a box of a picture (px of that picture; `scale`: how many of them make a CSS px) over the colour that shows where it is empty. */
export function readLevels(picture: HTMLCanvasElement, box: { x: number; y: number; w: number; h: number }, scale: number, fill: string): GlassLevels | null {
  if (reader === undefined) reader = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  // Points 1.5 CSS px apart tell text from colour: the box keeps its CSS size, unless it is huge.
  const w = Math.max(2, Math.min(READ, Math.round(box.w / scale)))
  const h = Math.max(2, Math.min(READ, Math.round(box.h / scale)))
  if (!reader) return null
  if (reader.canvas.width < w || reader.canvas.height < h) {
    reader.canvas.width = Math.max(reader.canvas.width, w)
    reader.canvas.height = Math.max(reader.canvas.height, h)
  }
  reader.fillStyle = fill
  reader.fillRect(0, 0, w, h)
  reader.drawImage(picture, box.x, box.y, box.w, box.h, 0, 0, w, h)
  let data: Uint8ClampedArray
  try {
    data = reader.getImageData(0, 0, w, h).data
  } catch {
    reader = undefined
    return null // (An image from another site: the page may draw it, not read it.)
  }
  const at = (x: number, y: number) => {
    const i = (Math.min(h - 1, y) * w + Math.min(w - 1, x)) * 4
    return (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255
  }
  let sum = 0
  let squares = 0
  let bright = 0
  let detail = 0
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      // A fixed jitter in each cell keeps the grid from locking onto lines of text.
      const a = Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1
      const b = Math.abs(Math.sin(x * 39.3468 + y * 11.135) * 43758.5453) % 1
      const px = Math.floor(((x + a) / GRID) * w)
      const py = Math.floor(((y + b) / GRID) * h)
      const l = at(px, py)
      // (1.5 px on: halfway between the next two.)
      detail += Math.abs((at(px + 1, py) + at(px + 2, py)) / 2 - l) + Math.abs((at(px, py + 1) + at(px, py + 2)) / 2 - l)
      sum += l
      squares += l * l
      bright += l >= 0.6 ? 1 : 0
    }
  }
  const n = GRID * GRID
  // Behind frost the page is pictured coarser than it is, and strokes a few px apart have run
  // together there by about as much.
  const coarse = Math.min(2, Math.max(1, 1 / scale))
  const luma = sum / n
  return { luma, contrast: Math.min(1, 2 * Math.sqrt(Math.max(0, squares / n - luma * luma))), bright: bright / n, detail: Math.min(1, (2 * detail * coarse) / n) }
}

const clearLook = (levels: GlassLevels) => {
  const busy = busyOf(levels)
  // (The bright share counts twice: white text on black needs the layer too.)
  const dim = CLEAR.dim * smooth(0.3, 0.75, Math.max(levels.luma, 2 * levels.bright)) + CLEAR.busy * busy * smooth(0.03, 0.2, levels.bright)
  return { dim, frost: CLEAR.frost * busy }
}

/** Dark labels on clear glass over a flat, light page; light ones over anything else. It keeps what it has near the line between the two. */
const toneOver = (levels: GlassLevels, was: 'light' | 'dark') =>
  was === 'light' ? (levels.luma < 0.6 || levels.contrast > 0.32 ? 'dark' : 'light') : levels.luma > 0.7 && levels.contrast < 0.22 ? 'light' : 'dark'

/** One glass's answer to its page: it is told what it reads, steps on the engine's frame, and changes a face. */
export function createAdapting(clear: boolean, dark: boolean) {
  let target: GlassLevels | null = null
  let shown: GlassLevels | null = null
  let tone: 'light' | 'dark' = dark ? 'dark' : 'light'
  let labels = dark ? 1 : 0
  let calling = 0
  const matters = (next: GlassLevels) => {
    if (!target) return true
    if (!clear) return (Object.keys(next) as (keyof GlassLevels)[]).some((key) => Math.abs(next[key] - target![key]) > STEP.reading)
    const [now, then] = [clearLook(target), clearLook(next)]
    return toneOver(next, tone) !== toneOver(target, tone) || Math.abs(then.dim - now.dim) >= STEP.dim || Math.abs(then.frost - now.frost) >= STEP.frost
  }
  return {
    /** Takes a reading; whether the glass has something to do about it. */
    read: (levels: GlassLevels) => {
      if (!matters(levels)) return false
      target = levels
      return true
    },
    /** Whether it still moves. `still`: no motion, it takes what it read at once. */
    step: (dt: number, still: boolean) => {
      if (!target) return false
      const first = !shown
      let moving = false
      if (!shown || still) shown = target
      else if (shown !== target) {
        const k = 1 - Math.exp(-Math.min(dt, 0.1) / (clear ? SETTLE.clear : SETTLE.frosted))
        const next = { ...shown }
        for (const key of Object.keys(next) as (keyof GlassLevels)[]) next[key] += (target[key] - next[key]) * k
        moving = (Object.keys(next) as (keyof GlassLevels)[]).some((key) => Math.abs(next[key] - target![key]) > 0.004)
        shown = moving ? next : target
      }
      if (clear) {
        const wanted = toneOver(target, tone)
        calling = wanted === tone ? 0 : calling + dt
        // (The first reading decides at once: nothing was shown before it.)
        if (wanted !== tone && (first || still || calling >= SETTLE.hold)) {
          tone = wanted
          calling = 0
        }
        const to = tone === 'dark' ? 1 : 0
        labels = first || still ? to : labels < to ? Math.min(to, labels + dt / SETTLE.fade) : Math.max(to, labels - dt / SETTLE.fade)
        moving ||= labels !== to || calling > 0
      }
      return moving
    },
    /** The labels' tone on clear glass, once it has read the page. (On frosted glass it is the glass's own.) */
    tone: () => (clear && target ? tone : null),
    /** `called`: the labels a strong colour of the glass calls for, whatever is behind it (`labelsOn`). */
    apply: (face: GlassFace, called: 'light' | 'dark' | null = null) => {
      if (!shown) return
      const busy = busyOf(shown)
      if (clear) {
        const look = clearLook(shown)
        face.frost = Math.max(face.frost ?? 0, Math.round(look.frost / 1.5) * 1.5)
        const light = called ? (called === 'light' ? 1 : 0) : labels
        face.dim = look.dim * light * light * (3 - 2 * light)
        return
      }
      const veil = Math.round(busy * 12) / 64
      face.lift = face.lift * (1 - veil) + ((called ? called === 'light' : dark) ? 0 : veil)
      face.gain *= 1 - veil
      face.curve *= 1 - veil
      face.saturation *= 1 - veil
      const flat = shown.luma * (1 - busy) * (1 - smooth(0.1, 0.4, shown.contrast))
      face.shadow = { ...face.shadow, alpha: Math.min(1, face.shadow.alpha * (1 + SHADOW.text * busy) * (1 - SHADOW.light * smooth(0.6, 0.95, flat))) }
    },
  }
}
