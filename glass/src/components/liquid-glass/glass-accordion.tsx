'use client'

// GlassAccordion — a list of glass pills that each open into a card. Press a pill and it grows,
// in width and height together, into a card that holds its content, while the other pills make
// room. Its label leaves at once; the content arrives once the card has room for it. Up and down
// buttons step from card to card without closing one, and a close button, or Escape, hands the
// card back to its pill.
//
//   <GlassAccordion>
//     <GlassAccordionPrevious />
//     <GlassAccordionNext />
//     <GlassAccordionList>
//       <GlassAccordionItem value="salah">
//         <GlassAccordionTrigger>Salah</GlassAccordionTrigger>
//         <GlassAccordionContent>Five prayers a day, facing the Kaaba.</GlassAccordionContent>
//       </GlassAccordionItem>
//       <GlassAccordionItem value="sawm">…</GlassAccordionItem>
//     </GlassAccordionList>
//     <GlassAccordionClose />
//   </GlassAccordion>
//
// The buttons are yours to place, with classes (they show only while a card is open); leave them
// out and Escape, or another pill, still closes a card. `value` and `onValueChange` say which
// card is open, to show something beside the list that goes with it.
//
// `variant="tiles"` is the other accordion: a block of glass tiles that lie against each other
// and part to let one open, for questions and answers. Its items are the accordion's own
// children, with no list and no buttons, and pressing an open tile closes it:
//
//   <GlassAccordion variant="tiles" defaultValue={['hours']}>
//     <GlassAccordionItem value="hours">
//       <GlassAccordionTrigger>When does the fast begin and end?</GlassAccordionTrigger>
//       <GlassAccordionContent>From dawn until sunset.</GlassAccordionContent>
//     </GlassAccordionItem>
//   </GlassAccordion>
//
// One item is open at a time unless `multiple` is set; `collapsible={false}` keeps one open.
// Both wear the glass of everything that opens over the page (Dialog's pane): they frost and
// bend the page behind them, so put the accordion over something.
// UI SDK owns the behaviour (the open items, the keyboard, headings, ARIA, find in page); the
// kit's engine owns the material. Needs @ui-sdk/core and @ui-sdk/react.
// Without WebGL2 the pills and the tiles are plain frosted panels. COPY VERBATIM. MIT — https://github.com/bilalgursen/liquid-glass

import { Accordion, AccordionHeader, AccordionItem, AccordionPanel, AccordionTrigger, createAccordionController } from '@ui-sdk/react/accordion'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'

import { getGlassEngine, type GlassTempo } from './engine'
import { GlassButton, type GlassButtonProps } from './glass-button'
import { GlassLayer, lightGlass, useGlassTempo, type GlassOptics } from './glass-layer'
import { usePanelDark } from './glass-surface'

export { createAccordionController }

export type GlassAccordionVariant = 'pills' | 'tiles'

export type GlassAccordionProps = {
  children?: ReactNode
  className?: string
  /** `pills` (default): pills that each open into a card. `tiles`: a block of tiles that part to let one open. */
  variant?: GlassAccordionVariant
  /** Tiles: whether the height goes a little past its size before it settles (default true). `false`: it settles without a bounce. */
  bounce?: boolean
  /** `quick`: a pill grows into its card in 300 ms and shrinks in 250, tiles part and close in 250 with a subtler bounce (Emil Kowalski's timings), not 450 ms and about 650. Default: the page's tempo (`setGlassTempo`), else `default`. */
  tempo?: GlassTempo
  /** The glass: how much tint covers the page (0–1, default 0.6: white on a light page; on a dark one the controls' grey, 0.7). */
  tint?: number
  /** The glass: how much the page is frosted, in px like CSS `blur()` (default 10.25). */
  blur?: number
  /** Fine-tuning of the glass: tint colour, the rim line, frost mix, bend. Merged over the accordion's own. */
  optics?: GlassOptics
} & Omit<ComponentProps<typeof Accordion>, 'children' | 'className' | 'render'>

export type GlassAccordionListProps = { children?: ReactNode; className?: string } & Omit<ComponentProps<'div'>, 'children' | 'className'>

export type GlassAccordionItemProps = { children?: ReactNode; className?: string } & Omit<ComponentProps<typeof AccordionItem>, 'children' | 'className' | 'render'>

export type GlassAccordionTriggerProps = { children?: ReactNode; className?: string } & Omit<ComponentProps<typeof AccordionTrigger>, 'children' | 'className' | 'render'>

export type GlassAccordionContentProps = { children?: ReactNode; className?: string } & Omit<ComponentProps<typeof AccordionPanel>, 'children' | 'className' | 'render'>

/** The up, down and close buttons. `children` replaces the icon. */
export type GlassAccordionControlProps = { children?: ReactNode; className?: string } & Omit<GlassButtonProps, 'children' | 'className' | 'disabled' | 'focusableWhenDisabled' | 'asChild'>

/**
 * The pills' motion, taken from Chánh Đại's Apple Accordion (chanhdai.com/components/apple-accordion,
 * MIT: the classes of its item, trigger and content). A pill becomes a card over 450 ms on
 * cubic-bezier(0.645, 0.045, 0.355, 1), width and height together. Its label leaves in 150 ms,
 * a tenth smaller, and comes back over 300 ms once the card has mostly shrunk (200 ms in). The
 * content leaves in 150 ms and arrives over 400 ms, rising 16 px, 150 ms after the card began
 * to grow. There the size is a CSS transition; here it is written on the engine's frame, since
 * a pill's glass has to be drawn at the size the pill has on that same frame. (The label's and
 * the content's times are in LABEL and CONTENT: Tailwind reads them from the source.)
 */
const MORPH = { seconds: 0.45, closeSeconds: 0.45, ease: [0.645, 0.045, 0.355, 1] as const }
/**
 * The quick tempo (`tempo="quick"`, GlassTempo in engine.ts): Emil Kowalski's budget for UI, under
 * 300 ms and closing faster than opening. The card grows in 300 ms and shrinks in 250; the
 * content arrives over 200 ms, 100 ms in, and leaves in 120; the label comes back over 150 ms
 * once the card is 150 ms into shrinking (LABEL_QUICK, CONTENT_QUICK).
 */
const MORPH_QUICK = { seconds: 0.3, closeSeconds: 0.25 }

/**
 * The tiles' motion, measured on Skiper UI's "Bouncy accordion" (skiper-ui.com/v1/skiper103) from a
 * 16 ms recording of its DOM. The height is a spring of stiffness 300 and damping 20 on a mass
 * of 1 (zeta 0.58): it goes 11% past its size about 240 ms in and has settled by 650 ms, and
 * closing it sinks as far under nothing and comes back. Without the bounce the same spring is
 * critically damped (2√300 ≈ 35). The space around the open tile and the corners run on the
 * same spring.
 */
const STIFFNESS = 300
const DAMPING = { bounce: 20, flat: 35 }
/**
 * The quick tempo: quicker, and its bounce subtler, in Emil Kowalski's budget (under 300 ms, a
 * bounce of 0.1–0.3). Stiffness 545 and damping 35 (zeta 0.75) go about 3% past the size and are
 * within 2% of it by 250 ms; without the bounce, critically damped (2√545 ≈ 47), also 250 ms.
 */
const TILES_QUICK = { stiffness: 545, bounce: 35, flat: 47 }
/** How far the open tile steps away from its neighbours, and how round a tile's free corners are (px). Both are in TILE too. */
const GAP = 10
const CORNER = 18

/**
 * The accordion's own glass: that of every surface that opens over the page (Dialog's pane and
 * GlassPopup's surfaces have the same values). Card's saturation under a 60% tint (white, or the
 * controls' own grey on a dark page: PANEL_DARK), a 10.25 px frost that lets 11% of the sharp page through and is a
 * little heavier at the rim, a bend that stays close to the edge, and a 0.3 px line: black at
 * 8% on light glass, white at 79% on dark. No light of its own: a pill, a card and a tile are
 * surfaces. (The up, down and close buttons are the kit's GlassButton, with its own glass.)
 */
const TINT = 0.6
const BLUR = 10.25
const OPTICS: GlassOptics = {
  bendMode: 'radial',
  borderColor: '#000000',
  borderAlpha: 0.08,
  borderWidth: 0.3,
  frostMix: 0.89,
  frostEdge: 1.15,
  saturation: 1.5,
  refraction: 1,
  bendDepth: 0.7,
  bendCurve: 12,
  dispersion: 0,
  magnify: 0,
  light: 0,
  cursorLight: false,
  shadow: 0,
}
const DARK = { borderColor: '#ffffff', borderAlpha: 0.79 }
/**
 * The tiles travel over a page that stays where it is. Each takes its picture of that page this
 * many px taller than itself, above and below (a tile only goes up and down), and reads from it
 * while it moves, instead of picturing the page again on every frame of the spring; a tile that
 * goes further takes one more. The other tiles are left out of the picture: they lie beside it,
 * not behind it, and they move too.
 */
const SLACK = { y: 256 }
const TILES = '[data-glass-accordion-item]'
/**
 * A pill travels up and down as the tiles do, and grows sideways into its card as well: by up
 * to the card's 400 px less its own width. Its picture has that much room beside it too. The
 * other pills and the buttons are left out of it.
 */
const ROOM = { x: 320, y: 256 }
const PILLS = '[data-glass-accordion-item],[data-glass-accordion-control]'

/**
 * A tile at rest, in CSS, so the first paint is right before any script runs. Alone at an end of
 * the block its outer corners are round; open, all four are, it keeps 10 px to each side, and
 * the tile above and the tile below round the corners that face it. Two closed tiles overlap by
 * 1 px, so their lines do not double. (The spring writes the same values inline while it moves,
 * and lets go once it rests.)
 */
// (One literal: Tailwind reads class names from the source as they are written.)
const TILE =
  'px-6 rounded-none first:rounded-t-[18px] last:rounded-b-[18px] data-[open]:my-[10px] data-[open]:rounded-[18px] [[data-open]+&]:rounded-t-[18px] has-[+[data-open]]:rounded-b-[18px] [[data-closed]+&]:data-[closed]:-mt-px'
// The look before the glass draws (first paint, and the permanent look without WebGL2).
// Text follows the glass's own tone once it draws, so it reads on any backdrop.
const FALLBACK =
  'border border-black/8 bg-white/(--glass-accordion-tint) text-neutral-900 backdrop-blur-(--glass-accordion-blur) backdrop-saturate-150 dark:border-white/8 dark:bg-(--glass-accordion-dark) dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900'
/** The answer clears as it comes: 0.3 s, from a 2 px blur and nothing to sharp, and back as it goes. */
const ANSWER =
  'transition-[opacity,filter] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[closed]/panel:opacity-0 group-data-[closed]/panel:blur-[2px] group-data-[starting-style]/panel:opacity-0 group-data-[starting-style]/panel:blur-[2px] motion-reduce:blur-none! motion-reduce:transition-none'

/**
 * A pill at rest, in CSS: it is as large as what it shows. Closed that is its label, a pill 56 px
 * tall; open it is its content, a card up to 400 px wide (and never wider than the accordion
 * less 80 px), and the label lies over its corner, unseen. (The line is a ring, not a border: it
 * takes no room, so the pill is exactly as large as its label.)
 */
const PILL = 'group/item w-fit rounded-[28px]'
const FROST =
  'bg-white/(--glass-accordion-tint) text-neutral-900 ring-1 ring-black/8 backdrop-blur-(--glass-accordion-blur) backdrop-saturate-150 dark:bg-(--glass-accordion-dark) dark:text-white dark:ring-white/8 data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900'
const HEADING = 'flex rounded-[inherit] group-data-[open]/item:absolute group-data-[open]/item:start-0 group-data-[open]/item:top-0'
/** The label gets out of the way at once (and out of the tab order as it has gone), and returns only after the card has mostly shrunk back, so it never spills over the card. */
const LABEL =
  'flex h-14 w-max origin-left cursor-pointer items-center gap-3 rounded-[inherit] ps-3.5 pe-8 text-left text-base font-medium whitespace-nowrap outline-none transition-[opacity,scale,visibility] delay-[200ms,200ms,0s] duration-[300ms,300ms,0s] ease-out focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-[#3291FF] group-data-[open]/item:invisible group-data-[open]/item:scale-90 group-data-[open]/item:opacity-0 group-data-[open]/item:delay-[0s,0s,150ms] group-data-[open]/item:duration-[150ms,150ms,0s] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 motion-reduce:group-data-[open]/item:scale-100 rtl:origin-right'
const LABEL_QUICK =
  'flex h-14 w-max origin-left cursor-pointer items-center gap-3 rounded-[inherit] ps-3.5 pe-8 text-left text-base font-medium whitespace-nowrap outline-none transition-[opacity,scale,visibility] delay-[150ms,150ms,0s] duration-[150ms,150ms,0s] ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-[#3291FF] group-data-[open]/item:invisible group-data-[open]/item:scale-90 group-data-[open]/item:opacity-0 group-data-[open]/item:delay-[0s,0s,150ms] group-data-[open]/item:duration-[150ms,150ms,0s] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 motion-reduce:group-data-[open]/item:scale-100 rtl:origin-right'
/** The card's content is sized by its own text, not by the pill it grows out of. (It stays to be seen until the card has shrunk back: 450 ms, 250 when quick.) */
const CARD =
  'group/panel absolute start-0 top-0 w-max max-w-[min(25rem,100cqw-5rem)] rounded-[inherit] outline-none transition-[visibility] duration-[450ms] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-[#3291FF] data-[open]:relative data-[closed]:not-[[hidden=until-found]]:invisible motion-reduce:transition-none'
const CARD_QUICK =
  'group/panel absolute start-0 top-0 w-max max-w-[min(25rem,100cqw-5rem)] rounded-[inherit] outline-none transition-[visibility] duration-[250ms] focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-[#3291FF] data-[open]:relative data-[closed]:not-[[hidden=until-found]]:invisible motion-reduce:transition-none'
/** The content leaves fast, and arrives once the card has room for it. */
const CONTENT =
  'flex flex-col gap-3 p-7 text-base text-pretty transition-[opacity,translate] delay-150 duration-[400ms] ease-out group-data-[closed]/panel:translate-y-4 group-data-[closed]/panel:opacity-0 group-data-[closed]/panel:delay-0 group-data-[closed]/panel:duration-150 group-data-[starting-style]/panel:translate-y-4 group-data-[starting-style]/panel:opacity-0 motion-reduce:group-data-[closed]/panel:translate-y-0 motion-reduce:group-data-[starting-style]/panel:translate-y-0'
const CONTENT_QUICK =
  'flex flex-col gap-3 p-7 text-base text-pretty transition-[opacity,translate] delay-100 duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] group-data-[closed]/panel:translate-y-4 group-data-[closed]/panel:opacity-0 group-data-[closed]/panel:delay-0 group-data-[closed]/panel:duration-[120ms] group-data-[starting-style]/panel:translate-y-4 group-data-[starting-style]/panel:opacity-0 motion-reduce:group-data-[closed]/panel:translate-y-0 motion-reduce:group-data-[starting-style]/panel:translate-y-0'
/** The span around an up, down or close button: it shows the button only while a card is open. */
const CONTROL =
  'inline-flex shrink-0 scale-90 opacity-0 transition-[opacity,scale] duration-150 ease-out data-[shown]:scale-100 data-[shown]:opacity-100 data-[shown]:duration-[250ms,150ms] motion-reduce:scale-100'

type Glass = { variant: GlassAccordionVariant; quick: boolean; tint: number; blur: number; optics: GlassOptics; look: CSSProperties }
/** An item the up and down buttons can step to: its `value`, and whether it can open. */
type Entry = { value: string; disabled: boolean }
type Steps = { open: boolean; next: (offset: -1 | 1) => Entry | undefined; step: (offset: -1 | 1) => void; close: () => void }

const GlassContext = createContext<Glass | null>(null)
const StepsContext = createContext<Steps | null>(null)

// ── What both accordions share ──

const px = (value: number) => `${value.toFixed(2)}px`

/**
 * Runs a motion a frame at a time until it rests (`advance` says whether it still moves), on
 * the engine's own frame, before it draws: the glass is then drawn with the size its host has
 * on that same frame. On a loop of its own the motion ran after the glass had drawn, and the
 * glass showed the host of the frame before. Without the engine (no WebGL2: plain panels) it
 * does run on frames of its own.
 */
function onFrames(advance: (dt: number) => boolean) {
  let running = false
  let release: (() => void) | null = null
  let frame = 0
  let last = 0
  const tick = (now: number) => {
    const dt = Math.min(0.064, Math.max(0, (now - last) / 1000))
    last = now
    running = advance(dt)
    frame = running ? requestAnimationFrame(tick) : 0
  }
  return {
    run() {
      if (running) return
      running = true
      const engine = getGlassEngine()
      if (engine) release = engine.drive((dt) => (running = advance(dt)))
      else {
        last = performance.now()
        frame = requestAnimationFrame(tick)
      }
    },
    stop() {
      release?.()
      cancelAnimationFrame(frame)
    },
  }
}

/**
 * The glass follows its host: its size, its corners, and where it now is on the page. Only a
 * host that changed is told, one whose own motion moved it (`own`) or that another pushed
 * along: glass told to measure draws again, and a host that lies still has nothing to draw.
 * Called once every host is written, so the page is laid out once for all of them.
 */
function follow(hosts: HTMLElement[], own: Set<HTMLElement>, placed: WeakMap<HTMLElement, string>) {
  for (const host of hosts) {
    const box = host.getBoundingClientRect()
    const at = `${box.left.toFixed(2)}|${box.top.toFixed(2)}|${box.width.toFixed(2)}|${box.height.toFixed(2)}`
    if (!own.has(host) && at === placed.get(host)) continue
    placed.set(host, at)
    host.dispatchEvent(new Event('glass-measure'))
  }
}

// ── The pills ──

/** A CSS `cubic-bezier(x1, y1, x2, y2)`: how far along (0–1) it is at a share of its time (0–1). */
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
  const slope = (a: number, b: number, t: number) => 3 * a * (1 - t) ** 2 + 6 * (b - a) * t * (1 - t) + 3 * (1 - b) * t * t
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 8; i++) {
      const d = slope(x1, x2, t)
      if (Math.abs(d) < 1e-6) break
      t = Math.min(1, Math.max(0, t - (at(x1, x2, t) - x) / d))
    }
    return at(y1, y2, t)
  }
}

const EASE = bezier(...MORPH.ease)

/** One side of a pill on its way from one size to another: where it is (`x`), `t` seconds into `d`. `k`: how much shorter than MORPH this way is (see `head`). */
type Tween = { from: number; to: number; x: number; t: number; d: number; k: number }
type Pill = {
  open: boolean
  width: Tween
  height: Tween
  /** On its way: its size is written on it. At rest it is as large as what it shows (see PILL). */
  moving: boolean
}

const tween = (): Tween => ({ from: 0, to: 0, x: 0, t: 0, d: 0, k: 1 })

/**
 * Heads a side for a new size, from where it is. Turned back before it arrived, the way back
 * takes as much less time as the way it had come was short of the whole: what a CSS transition
 * does when it is reversed, so a pill pressed again half way does not crawl back.
 */
function head(side: Tween, from: number, to: number, time: { seconds: number; closeSeconds: number }) {
  const back = side.t < side.d && Math.abs(to - side.from) < 0.5
  const come = side.d > 0 ? EASE(Math.min(1, side.t / side.d)) : 1
  side.k = back ? Math.min(1, Math.max(0, come * side.k + (1 - side.k))) : 1
  side.from = side.x = from
  side.to = to
  side.t = 0
  side.d = (to >= from ? time.seconds : time.closeSeconds) * side.k
}

/** `dt` seconds on. Returns whether the side still moves. */
function walk(side: Tween, dt: number) {
  side.t += dt
  if (side.t >= side.d) {
    side.x = side.to
    return false
  }
  side.x = side.from + (side.to - side.from) * EASE(side.t / side.d)
  return true
}

/**
 * Drives the pills of one accordion: reads which are open from the DOM whenever that changes,
 * heads each pill that changed for its new size, and writes width and height every frame until
 * it is there. Focus follows the card. `report` is told the items, in order, when they change.
 * Returns the cleanup.
 */
function bindPills(root: HTMLElement, report: (entries: Entry[]) => void, quick: () => boolean) {
  const pills = new WeakMap<HTMLElement, Pill>()
  const placed = new WeakMap<HTMLElement, string>()
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let reported = ''

  /** This accordion's own: not those of an accordion inside one of its cards. */
  const all = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].filter((el) => el.closest('[data-glass-accordion]') === root)
  const part = (host: HTMLElement, name: string) => host.querySelector<HTMLElement>(`:scope > [data-glass-accordion-clip] > [data-glass-accordion-${name}]`)

  /** A pill on its way has its size written on it; at rest it gives its size back to CSS. */
  const write = (host: HTMLElement, pill: Pill) => {
    host.style.width = pill.moving ? px(pill.width.x) : ''
    host.style.height = pill.moving ? px(pill.height.x) : ''
  }

  const frames = onFrames((dt) => {
    const hosts = all(PILLS)
    const own = new Set<HTMLElement>()
    let moving = false
    for (const host of hosts) {
      const pill = pills.get(host)
      if (!pill?.moving) continue
      // (Both sides are stepped: `||` alone would leave the height where it is.)
      const wide = walk(pill.width, dt)
      const tall = walk(pill.height, dt)
      pill.moving = wide || tall
      write(host, pill)
      own.add(host)
      moving ||= pill.moving
    }
    follow(hosts, own, placed)
    return moving
  })

  /** Heads every pill that opened or closed for its new size. `still`: go there at once. */
  const aim = (still: boolean) => {
    const hosts = all(TILES)
    const entries = hosts.map((host) => ({ value: host.getAttribute('data-glass-accordion-item') ?? '', disabled: host.hasAttribute('data-disabled') })).filter((entry) => entry.value)
    const key = JSON.stringify(entries)
    if (key !== reported) {
      reported = key
      report(entries)
    }
    const own = new Set<HTMLElement>()
    let opened: HTMLElement | null = null
    let closed: HTMLElement | null = null
    let moving = false
    for (const host of hosts) {
      const open = host.hasAttribute('data-open')
      const pill = pills.get(host)
      if (!pill) {
        // A pill met for the first time is where it rests: nothing plays as the page loads.
        pills.set(host, { open, width: tween(), height: tween(), moving: false })
        continue
      }
      if (open === pill.open) continue
      pill.open = open
      if (open) opened = host
      else closed = host
      // A pill that opens is lit softly as it grows (the engine's rule, above GLOW).
      if (open) lightGlass(host)
      // From what it showed to what it shows now: its label, or its content.
      const heading = part(host, 'heading')
      const card = part(host, 'panel')
      const leaving = open ? heading : card
      const arriving = open ? card : heading
      const grows = !!arriving && !still && !reduced.matches
      if (arriving && grows) {
        // (A pill caught half way turns where it is.)
        const was = leaving ?? arriving
        const from = pill.moving ? { width: pill.width.x, height: pill.height.x } : { width: was.offsetWidth, height: was.offsetHeight }
        const time = quick() ? MORPH_QUICK : MORPH
        head(pill.width, from.width, arriving.offsetWidth, time)
        head(pill.height, from.height, arriving.offsetHeight, time)
      }
      pill.moving = grows
      // Before the next paint: an opening pill starts from the size it has, not from its card's.
      write(host, pill)
      own.add(host)
      moving ||= pill.moving
    }
    follow(all(PILLS), own, placed)
    if (moving) frames.run()
    // Focus follows the card: into the one a pill has just opened, and back to the pill when
    // its card closes and no other opens (Escape, the close button). The up and down buttons
    // keep it, so pressing one again keeps stepping.
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root.contains(active)) return
    const onLabel = !!active.closest('[data-glass-accordion-heading]')
    if (opened && onLabel) part(opened, 'panel')?.focus({ preventScroll: true })
    else if (closed && !onLabel && !hosts.some((host) => host.hasAttribute('data-open'))) part(closed, 'heading')?.querySelector('button')?.focus({ preventScroll: true })
  }

  aim(true)
  // What is open is written on the items (`data-open`); a card's content comes into the page as it opens.
  const marked = (node: Node) => node instanceof HTMLElement && (node.matches('[data-glass-accordion-item],[data-glass-accordion-panel]') || !!node.querySelector(TILES))
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some(marked))) aim(false)
  })
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open', 'data-disabled'] })
  return () => {
    observer.disconnect()
    frames.stop()
  }
}

// ── The tiles ──

type Spring = { x: number; v: number; to: number }
type Tile = {
  /** The panel's height in px: under 0 it is the space the tile gives up below. */
  height: Spring
  /** Open and settled: the height is the content's own (`auto`). */
  settled: boolean
  /** Whether it was open when it was last aimed: a tile that has just opened is lit once. */
  open: boolean
  marginTop: Spring
  marginBottom: Spring
  top: Spring
  bottom: Spring
}

const spring = (x: number): Spring => ({ x, v: 0, to: x })

/** One step of a spring on a mass of 1, in slices of a quarter of a millisecond at most (coarser ones lose some of the bounce). Returns whether it still moves. */
function step(s: Spring, stiffness: number, damping: number, dt: number) {
  if (s.x === s.to && s.v === 0) return false
  const slices = Math.max(1, Math.ceil(dt / 0.00025))
  const h = dt / slices
  for (let i = 0; i < slices; i++) {
    s.v += (-stiffness * (s.x - s.to) - damping * s.v) * h
    s.x += s.v * h
  }
  if (Math.abs(s.x - s.to) < 0.05 && Math.abs(s.v) < 0.5) {
    s.x = s.to
    s.v = 0
    return false
  }
  return true
}

/**
 * Drives the tiles of one accordion: reads which are open from the DOM whenever that changes,
 * aims each tile's springs at its new rest, and writes height, space and corners every frame
 * until they rest. Returns the cleanup.
 */
function bindTiles(root: HTMLElement, feel: () => { k: number; c: number }) {
  const tiles = new WeakMap<HTMLElement, Tile>()
  const placed = new WeakMap<HTMLElement, string>()
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')

  const hostsOf = () => ([...root.children] as HTMLElement[]).filter((el) => el.hasAttribute('data-glass-accordion-item'))
  const panelOf = (host: HTMLElement) => ([...host.children] as HTMLElement[]).find((el) => el.hasAttribute('data-glass-accordion-panel'))

  /** Writes a tile as its springs have it. A tile at rest gives its space and corners back to CSS. */
  const write = (host: HTMLElement, tile: Tile) => {
    const style = host.style
    const edges = tile.marginTop.x !== tile.marginTop.to || tile.marginBottom.x !== tile.marginBottom.to || tile.top.x !== tile.top.to || tile.bottom.x !== tile.bottom.to
    if (edges) {
      const top = px(Math.max(0, tile.top.x))
      const bottom = px(Math.max(0, tile.bottom.x))
      style.marginTop = px(tile.marginTop.x)
      style.marginBottom = px(tile.marginBottom.x)
      style.borderTopLeftRadius = style.borderTopRightRadius = top
      style.borderBottomLeftRadius = style.borderBottomRightRadius = bottom
    } else {
      style.marginTop = style.marginBottom = style.borderTopLeftRadius = style.borderTopRightRadius = style.borderBottomLeftRadius = style.borderBottomRightRadius = ''
    }
    const panel = panelOf(host)
    if (panel) {
      // A height cannot go under nothing: what is left over pulls the tile's own end up instead.
      panel.style.height = tile.settled ? '' : px(Math.max(0, tile.height.x))
      panel.style.marginBottom = tile.settled || tile.height.x >= 0 ? '' : px(tile.height.x)
    }
  }

  /** One frame of the springs, `dt` seconds on: every tile is stepped and written, and its glass told. Returns whether any still moves. */
  const frames = onFrames((dt) => {
    const { k, c } = feel()
    const hosts = hostsOf()
    const own = new Set<HTMLElement>()
    let moving = false
    for (const host of hosts) {
      const tile = tiles.get(host)
      if (!tile) continue
      const springs = [tile.height, tile.marginTop, tile.marginBottom, tile.top, tile.bottom]
      const was = springs.map((s) => s.x)
      const height = step(tile.height, k, c, dt)
      const edges = [tile.marginTop, tile.marginBottom, tile.top, tile.bottom].map((s) => step(s, k, c, dt)).some(Boolean)
      // Open and at rest: the content keeps its own height from here (it may wrap, or grow).
      const settles = !height && tile.height.to > 0 && !tile.settled
      if (settles) tile.settled = true
      write(host, tile)
      // (A spring that came to rest on this frame no longer moves, and still changed its tile.)
      if (settles || springs.some((s, i) => s.x !== was[i])) own.add(host)
      moving ||= height || edges
    }
    follow(hosts, own, placed)
    return moving
  })

  /** Aims every tile at its rest for what is open now. `still`: go there at once. */
  const aim = (still: boolean) => {
    const hosts = hostsOf()
    const open = hosts.map((host) => host.hasAttribute('data-open'))
    const own = new Set<HTMLElement>()
    let moving = false
    hosts.forEach((host, i) => {
      const above = i > 0 && open[i - 1]
      const below = i < hosts.length - 1 && open[i + 1]
      const rest = {
        marginTop: open[i] ? GAP : i === 0 || above ? 0 : -1,
        marginBottom: open[i] ? GAP : 0,
        top: open[i] || i === 0 || above ? CORNER : 0,
        bottom: open[i] || i === hosts.length - 1 || below ? CORNER : 0,
      }
      const panel = panelOf(host)
      let tile = tiles.get(host)
      if (!tile) {
        // A tile met for the first time is where it rests: nothing plays as the page loads.
        tile = { height: spring(0), settled: open[i], open: open[i], marginTop: spring(rest.marginTop), marginBottom: spring(rest.marginBottom), top: spring(rest.top), bottom: spring(rest.bottom) }
        tiles.set(host, tile)
        return
      }
      // A tile that opens is lit softly as it parts from the others (the engine's rule, above GLOW).
      if (open[i] && !tile.open && !still && !reduced.matches) lightGlass(host)
      tile.open = open[i]
      tile.marginTop.to = rest.marginTop
      tile.marginBottom.to = rest.marginBottom
      tile.top.to = rest.top
      tile.bottom.to = rest.bottom
      if (open[i]) {
        // Up to the content's height, from wherever the panel is. (An open tile at rest keeps its own.)
        if (!tile.settled) tile.height.to = (panel?.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0
      } else {
        // A tile at rest comes down from the height it has; one caught half way turns where it is.
        if (tile.settled) {
          tile.height.x = panel?.offsetHeight ?? 0
          tile.height.v = 0
          tile.settled = false
        }
        tile.height.to = 0
      }
      const springs = [tile.height, tile.marginTop, tile.marginBottom, tile.top, tile.bottom]
      const jumps = still || reduced.matches
      if (jumps) {
        for (const s of springs) {
          s.x = s.to
          s.v = 0
        }
        if (open[i]) tile.settled = true
      }
      const turned = springs.some((s) => s.x !== s.to || s.v !== 0)
      // Before the next paint: an opening panel starts from the height it has, not from its own.
      write(host, tile)
      if (turned || jumps) own.add(host)
      moving ||= turned
    })
    follow(hosts, own, placed)
    if (moving) frames.run()
  }

  aim(true)
  // What is open is written on the items (`data-open`); a panel comes into the page as it opens.
  const observer = new MutationObserver((records) => {
    if (records.some((record) => record.type === 'attributes' || [...record.addedNodes, ...record.removedNodes].some((node) => node instanceof HTMLElement && (node.hasAttribute('data-glass-accordion-item') || node.hasAttribute('data-glass-accordion-panel'))))) aim(false)
  })
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open'] })
  return () => {
    observer.disconnect()
    frames.stop()
  }
}

// ── The parts ──

export function GlassAccordion({ children, className = '', variant = 'pills', bounce = true, tint: ownTint, blur = BLUR, optics, tempo, controller: given, onKeyDown, ...options }: GlassAccordionProps) {
  const root = useRef<HTMLDivElement>(null)
  const quick = useGlassTempo(tempo) === 'quick'
  // (Read on every frame: a change of tempo or bounce takes effect at once.)
  const feel = useRef({ k: STIFFNESS, c: DAMPING.bounce })
  feel.current = quick ? { k: TILES_QUICK.stiffness, c: bounce ? TILES_QUICK.bounce : TILES_QUICK.flat } : { k: STIFFNESS, c: bounce ? DAMPING.bounce : DAMPING.flat }
  const quickNow = useRef(quick)
  quickNow.current = quick
  const [entries, setEntries] = useState<Entry[]>([])
  useEffect(() => {
    if (!root.current) return
    return variant === 'tiles' ? bindTiles(root.current, () => feel.current) : bindPills(root.current, setEntries, () => quickNow.current)
  }, [variant])
  // The up, down and close buttons open and close through a controller: yours, or the accordion's own.
  const own = useMemo(() => createAccordionController(), [])
  const controller = given ?? own
  const tint = ownTint ?? TINT
  const panel = usePanelDark()
  const darkTint = ownTint ?? panel.tint
  // Yours over the accordion's own; a line colour or opacity of yours applies to dark glass too.
  const glass = useMemo<Glass>(
    () => ({
      variant,
      quick,
      tint,
      blur,
      optics: {
        ...OPTICS,
        ...optics,
        dark: { ...DARK, tintColor: panel.color, tint: darkTint, ...(optics?.borderColor ? { borderColor: optics.borderColor } : null), ...(optics?.borderAlpha !== undefined ? { borderAlpha: optics.borderAlpha } : null), ...optics?.dark },
      },
      look: { '--glass-accordion-tint': `${Math.min(1, Math.max(0, tint)) * 100}%`, '--glass-accordion-dark': `color-mix(in srgb, ${panel.color} ${Math.min(1, Math.max(0, darkTint)) * 100}%, transparent)`, '--glass-accordion-blur': `${Math.max(0, blur)}px` } as CSSProperties,
    }),
    [variant, quick, tint, blur, optics, panel, darkTint],
  )
  if (variant === 'tiles')
    return (
      <GlassContext.Provider value={glass}>
        <Accordion ref={root} className={`flex w-full flex-col ${className}`} controller={given} onKeyDown={onKeyDown} {...options}>
          {children}
        </Accordion>
      </GlassContext.Provider>
    )
  /** The item `offset` away from the open one that can open, if there is one. */
  const next = (open: string[], offset: -1 | 1) => {
    let i = entries.findIndex((entry) => open.includes(entry.value))
    if (i === -1) return undefined
    do {
      i += offset
    } while (entries[i]?.disabled)
    return entries[i]
  }
  return (
    <GlassContext.Provider value={glass}>
      <Accordion
        ref={root}
        data-glass-accordion=""
        className={`@container relative isolate w-full ${className}`}
        controller={controller}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          onKeyDown?.(event)
          // Escape hands the open card back to its pill. (Focus follows: see `bindPills`.)
          if (event.key !== 'Escape' || event.defaultPrevented || !controller.getValue().length) return
          if (controller.closeAll()) event.preventDefault()
        }}
        {...options}
      >
        {(state: { value: string[] }) => (
          <StepsContext.Provider value={{ open: state.value.length > 0, next: (offset) => next(state.value, offset), // (From what is open as the button is pressed, not as it was last drawn.)
            step: (offset) => {
              const to = next(controller.getValue(), offset)
              if (to) controller.setValue([to.value])
            },
            close: () => void controller.closeAll() }}>
            {children}
          </StepsContext.Provider>
        )}
      </Accordion>
    </GlassContext.Provider>
  )
}

/** The pills, one under the other, each as wide as its own label. (The tiles need no list.) */
export function GlassAccordionList({ children, className = '', ...rest }: GlassAccordionListProps) {
  return (
    <div role="list" className={`flex flex-col items-start gap-3 ${className}`} {...rest}>
      {children}
    </div>
  )
}

/** One item: a trigger and the content it opens. `value` names it in the accordion's `value`. */
export function GlassAccordionItem({ children, className = '', style, value, ...rest }: GlassAccordionItemProps) {
  const glass = useContext(GlassContext)
  if (glass?.variant === 'tiles')
    return (
      <AccordionItem data-glass-host="" data-glass-accordion-item="" className={`${TILE} ${FALLBACK} ${className}`} style={{ ...glass?.look, ...(style as CSSProperties) }} value={value} {...rest}>
        {/* The glass layer must be the host's first child. */}
        <GlassLayer material="clear" tint={glass?.tint ?? TINT} blur={glass?.blur ?? BLUR} swell={false} slack={SLACK} except={TILES} optics={glass?.optics ?? OPTICS} />
        {/* A slight shadow, under the glass: an outer box-shadow never paints inside its own box. */}
        <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[0_1px_2px_rgb(0_0_0/0.05)]" style={{ zIndex: -2 }} />
        {children}
      </AccordionItem>
    )
  return (
    <AccordionItem role="listitem" data-glass-host="" data-glass-accordion-item={value ?? ''} className={`${PILL} ${FROST} ${className}`} style={{ ...glass?.look, ...(style as CSSProperties) }} value={value} {...rest}>
      {/* The glass layer must be the host's first child. */}
      <GlassLayer material="clear" tint={glass?.tint ?? TINT} blur={glass?.blur ?? BLUR} swell={false} slack={ROOM} except={PILLS} optics={glass?.optics ?? OPTICS} />
      {/* A slight shadow, under the glass: an outer box-shadow never paints inside its own box. */}
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[0_1px_2px_rgb(0_0_0/0.05)]" style={{ zIndex: -2 }} />
      {/* What the pill shows is cut to its shape while it grows. (Not the pill itself: its glass reaches past its edge.) */}
      <div data-glass-accordion-clip="" className="relative size-full overflow-hidden rounded-[inherit]">
        {children}
      </div>
    </AccordionItem>
  )
}

/**
 * The label: a button in a heading (an `h3`) that opens its item. A pill's carries a plus, and
 * goes while its card is open; a tile's carries an arrow that turns over, and closes the tile too.
 */
export function GlassAccordionTrigger({ children, className = '', ...rest }: GlassAccordionTriggerProps) {
  const glass = useContext(GlassContext)
  if (glass?.variant === 'tiles')
    return (
      <AccordionHeader className="flex">
        <AccordionTrigger
          className={`group/trigger flex flex-1 cursor-pointer items-start justify-between gap-4 rounded-lg py-2.5 text-left text-base font-semibold outline-none hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-[#3291FF] data-[disabled]:cursor-not-allowed data-[disabled]:no-underline data-[disabled]:opacity-40 ${className}`}
          {...rest}
        >
          {children}
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="pointer-events-none mt-1 size-4 shrink-0 opacity-60 transition-transform duration-200 group-aria-expanded/trigger:rotate-180 motion-reduce:transition-none"
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </AccordionTrigger>
      </AccordionHeader>
    )
  return (
    <AccordionHeader data-glass-accordion-heading="" className={HEADING}>
      <AccordionTrigger className={`${glass?.quick ? LABEL_QUICK : LABEL} ${className}`} {...rest}>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none size-7 shrink-0">
          <circle cx="12" cy="12" r="10" />
          <path d="M8 12h8M12 8v8" />
        </svg>
        {children}
      </AccordionTrigger>
    </AccordionHeader>
  )
}

/**
 * The content. It leaves the page while closed; `keepMounted` keeps it, hidden, and
 * `hiddenUntilFound` lets find in page open it (both can be set on the accordion for all).
 * A card takes focus as it opens.
 */
export function GlassAccordionContent({ children, className = '', ...rest }: GlassAccordionContentProps) {
  const glass = useContext(GlassContext)
  if (glass?.variant === 'tiles')
    return (
      // (It stays to be seen until the spring has closed it: 0.7 s covers the bounce, 0.4 s when quick.)
      <AccordionPanel data-glass-accordion-panel="" className={`group/panel overflow-hidden transition-[visibility] ${glass.quick ? 'duration-400' : 'duration-700'} data-[closed]:not-[[hidden=until-found]]:invisible motion-reduce:transition-none`} {...rest}>
        <div className={`pb-2.5 text-base leading-relaxed text-current/70 ${ANSWER} ${className}`}>{children}</div>
      </AccordionPanel>
    )
  return (
    <AccordionPanel data-glass-accordion-panel="" tabIndex={-1} className={glass?.quick ? CARD_QUICK : CARD} {...rest}>
      <div className={`${glass?.quick ? CONTENT_QUICK : CONTENT} ${className}`}>{children}</div>
    </AccordionPanel>
  )
}

/**
 * An up, down or close button: the kit's own GlassButton, as a 36 px disc. It is there only
 * while a card is open: the span around it fades and grows it in, and carries your classes.
 */
function Control({ children, className = '', shown, disabled, ...rest }: GlassAccordionControlProps & { shown: boolean; disabled?: boolean }) {
  return (
    <span data-shown={shown ? '' : undefined} className={`${CONTROL} ${className}`}>
      <GlassButton
        data-glass-accordion-control=""
        inert={!shown}
        disabled={disabled}
        // (Not `disabled` alone: a disabled button drops focus to the page when the last step reaches the end.)
        focusableWhenDisabled
        pull={false}
        className="size-9! px-0! after:absolute after:-inset-1 [&_svg]:size-5!"
        {...rest}
      >
        {children}
      </GlassButton>
    </span>
  )
}

const icon = (path: string) => (
  <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" className="pointer-events-none">
    <path d={path} />
  </svg>
)

/** Opens the item above the open one, without closing the card. Dimmed when there is none. */
export function GlassAccordionPrevious({ children, onClick, ...rest }: GlassAccordionControlProps) {
  const steps = useContext(StepsContext)
  const to = steps?.next(-1)
  return (
    <Control aria-label="Previous" shown={!!steps?.open} disabled={!to} onClick={(event, details) => (steps?.step(-1), onClick?.(event, details))} {...rest}>
      {children ?? icon('m18 15-6-6-6 6')}
    </Control>
  )
}

/** Opens the item below the open one, without closing the card. Dimmed when there is none. */
export function GlassAccordionNext({ children, onClick, ...rest }: GlassAccordionControlProps) {
  const steps = useContext(StepsContext)
  const to = steps?.next(1)
  return (
    <Control aria-label="Next" shown={!!steps?.open} disabled={!to} onClick={(event, details) => (steps?.step(1), onClick?.(event, details))} {...rest}>
      {children ?? icon('m6 9 6 6 6-6')}
    </Control>
  )
}

/** Closes the open card, and focus returns to its pill. */
export function GlassAccordionClose({ children, onClick, ...rest }: GlassAccordionControlProps) {
  const steps = useContext(StepsContext)
  return (
    <Control
      aria-label="Close"
      shown={!!steps?.open}
      onClick={(event, details) => {
        // (Safari does not focus a button it is pressed with: focus goes back to the pill from here.)
        event.currentTarget.focus({ preventScroll: true })
        steps?.close()
        onClick?.(event, details)
      }}
      {...rest}
    >
      {children ?? icon('M18 6 6 18M6 6l12 12')}
    </Control>
  )
}

export default GlassAccordion
