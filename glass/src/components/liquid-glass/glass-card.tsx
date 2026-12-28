'use client'

// GlassCard — a card made of glass. Your content sits on it, the glass softens or bends what
// lies behind the card, and answers it, so the text stays readable.
//
//   <GlassCard className="w-64 p-5">…</GlassCard>                              // frosted glass
//   <GlassCard surface="clear" className="w-64 p-5">…</GlassCard>              // clear glass: sharp, bent at the rim
//   <GlassCard tintAmount="tinted" className="w-64 p-5">…</GlassCard>          // frostier (or "clear", or 0–1)
//   <GlassCard tintColor="#0088ffb3" className="w-64 p-5">…</GlassCard>        // coloured glass
//   <GlassCard live className="size-44 p-4">…</GlassCard>                      // something moves behind it
//   <GlassCard surface="liquid" className="w-64 p-5">…</GlassCard>             // the kit's own glass
//   <GlassCard material="tinted" className="bg-sky-500 p-5 text-white">…</GlassCard>
//
// The glass takes the card's corners (rounded-[28px] unless you bring a `rounded-*` class)
// and stays still under the pointer: a card holds content, it is not a button. Size and
// padding are yours, with classes. COPY VERBATIM. MIT — https://github.com/bilalgursen/liquid-glass

import { useMemo, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'

import { GlassLayer, type GlassMaterial, type GlassOptics } from './glass-layer'
import { useGlassSurface, type GlassLook, type GlassSurface } from './glass-surface'

export type GlassCardProps = {
  children?: ReactNode
  /** Glass look. Default `clear`: frosts and bends what is behind. `tinted` takes the card's own background colour. */
  material?: GlassMaterial
  /** Which glass: the milky `frosted`; `clear`, sharp and bent at the rim; the kit's own `liquid`; or `hybrid`, frosted with a brighter rim whose light follows the pointer (see glass-surface.tsx). Default: the nearest GlassSurfaceProvider's, else `frosted` (`liquid` where you tint or tune the glass yourself with `tint`, `blur` or `optics`). */
  surface?: GlassSurface | 'clear'
  /** `frosted`: how much of the material there is, from `clear` (0: more of what is behind shows through) to `tinted` (1: frostier, flatter). Default 0.5. */
  tintAmount?: 'clear' | 'default' | 'tinted' | number
  /** `frosted` and `clear`: coloured glass, in any CSS colour. Its opacity is how strongly it colours: `#0088ff40` a little, `#0088ffb3` a lot. */
  tintColor?: string
  /** `frosted` and `clear`: the glass answers what is behind it (busy, bright or flat), so your text stays readable. Default true. */
  adaptive?: boolean
  /** `liquid`: how much tint covers the backdrop (0–1). Default: 0.85 of white on a light page, 0.62 of a dark grey on a dark one; yours applies to both. */
  tint?: number
  /** `liquid`: how much the backdrop is frosted, in px like CSS `blur()` (default 3). `0` shows it sharp. */
  blur?: number
  /** Repaint the backdrop every frame, for content that moves behind the card. It then draws while on screen. */
  live?: boolean
  /** `liquid`: fine-tuning of the glass: tint colour, a rim line, frost mix, bend, light and shadow. Merged over the card's own. */
  optics?: GlassOptics
  className?: string
} & Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className'>

// The numbers of `frosted` and `clear` are in glass-surface.tsx. Those of `liquid`: the rim pulls the backdrop towards the centre by 6.5% of the viewport,
// fading as (1 − d / (0.7 × half))^12, so the bend stays close to the edge; then a 3 px frost over
// the bent picture, 1.5 times as saturated, under an 85% white tint (62% of rgb(40 40 40) on a dark
// page). Light glass draws no line at its edge. Dark glass has a white line at 45% just inside its
// rim, 0.95 px wide, and a 0.1 px black outline at 17% on its very edge (DARK, below). The dark
// tint, the frost and the saturation are those of Glisse's glass (github.com/0kzh/glisse, MIT);
// the white tint is heavier than its 60%, so what is on a light card reads over any colour. No
// colour split, no light. The drop shadow is CSS (SHADOW, below), two soft layers under the card,
// so it reads the same at every card size.
const CARD_OPTICS: GlassOptics = {
  bendMode: 'radial',
  // Light glass has neither line: their colours and widths stay, so a `borderAlpha` or an
  // `outlineAlpha` of yours is all it takes to draw one.
  borderColor: '#000000',
  borderAlpha: 0,
  borderWidth: 0.95,
  outlineColor: '#000000',
  outlineAlpha: 0,
  outlineWidth: 0.1,
  frostMix: 1,
  frostEdge: 1,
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
const SHADOW = '0 16.5px 36px rgba(0, 0, 0, 0.08), 0 26.4px 55.9px rgba(0, 0, 0, 0.08)'
const TINT = 0.85
/** Dark glass: its own tint colour and cover, a white line just inside the rim and a faint black outline on the very edge. */
const DARK = { tintColor: '#282828', tint: 0.62, borderColor: '#ffffff', borderAlpha: 0.45, outlineColor: '#000000', outlineAlpha: 0.17 }
const BLUR = 3

// The look before the glass draws (first paint, and the permanent look without WebGL2):
// the same tint, frost and line in CSS, through --glass-card-tint (-dark) and --glass-card-blur.
const fallback: Record<GlassMaterial, string> = {
  // Text follows the glass's own tone once it draws, so it reads on any backdrop.
  clear:
    'border border-transparent bg-white/(--glass-card-tint) text-neutral-900 backdrop-blur-(--glass-card-blur) backdrop-saturate-150 dark:border-white/45 dark:bg-[#282828]/(--glass-card-tint-dark) dark:text-white data-[glass-tone=dark]:text-white data-[glass-tone=light]:text-neutral-900',
  tinted: '',
}

const AMOUNT = { clear: 0, default: 0.5, tinted: 1 }

export function GlassCard({ children, material = 'clear', surface: ownSurface, tintAmount = 'default', tintColor, adaptive = true, tint, blur: ownBlur, live = false, optics, className = '', style, ...rest }: GlassCardProps) {
  // (A tint, a frost or optics of yours are those of `liquid`.)
  const around = useGlassSurface(ownSurface === 'clear' ? undefined : ownSurface, tint === undefined && ownBlur === undefined && !optics ? 'frosted' : 'liquid')
  const surface = ownSurface === 'clear' ? ownSurface : around
  const made: GlassLook = { amount: typeof tintAmount === 'number' ? tintAmount : AMOUNT[tintAmount], color: tintColor, adaptive }
  const blur = ownBlur ?? BLUR
  // Rounded unless you bring your own corners: any `rounded-*` class replaces the default
  // (the stylesheet's order, not the class order, would otherwise decide which one wins).
  const corners = /(^|\s)!?rounded-/.test(className) ? '' : 'rounded-[28px]'
  const look = {
    '--glass-card-tint': `${Math.min(1, Math.max(0, tint ?? TINT)) * 100}%`,
    '--glass-card-tint-dark': `${Math.min(1, Math.max(0, tint ?? DARK.tint)) * 100}%`,
    '--glass-card-blur': `${Math.max(0, blur)}px`,
  } as CSSProperties
  // Yours over the card's own. Dark glass has its own tint, line and outline; a `tint`, a line or
  // outline colour, or a line or outline opacity of yours applies to it too.
  const glass = useMemo<GlassOptics>(
    () => ({
      ...CARD_OPTICS,
      ...optics,
      dark: {
        tintColor: DARK.tintColor,
        tint: tint ?? DARK.tint,
        borderColor: optics?.borderColor ?? DARK.borderColor,
        borderAlpha: optics?.borderAlpha ?? DARK.borderAlpha,
        outlineColor: optics?.outlineColor ?? DARK.outlineColor,
        outlineAlpha: optics?.outlineAlpha ?? DARK.outlineAlpha,
        ...optics?.dark,
      },
    }),
    [optics, tint],
  )
  return (
    <div data-glass-host="" className={`${corners} ${fallback[material]} ${className}`} style={{ ...look, ...style }} {...rest}>
      {/* The glass layer must be the host's first child. */}
      <GlassLayer material={material} surface={surface} darkSurface={surface === 'hybrid' ? 'liquid' : undefined} look={made} tint={tint ?? TINT} blur={blur} live={live} swell={false} optics={glass} />
      {/* The drop shadow, under the glass: an outer box-shadow never paints inside its own box. (The `frosted` and `clear` faces cast their own; a `hybrid` card has that face on a light page only, and is the kit's own card on a dark one.) */}
      {((surface !== 'frosted' && surface !== 'clear') || material !== 'clear') && (
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-0 rounded-[inherit] ${surface === 'hybrid' && material === 'clear' ? 'hidden dark:block [[data-glass-tone=dark]>&]:block [[data-glass-tone=light]>&]:hidden' : ''}`}
          style={{ zIndex: -2, boxShadow: SHADOW }}
        />
      )}
      {children}
    </div>
  )
}

export default GlassCard
