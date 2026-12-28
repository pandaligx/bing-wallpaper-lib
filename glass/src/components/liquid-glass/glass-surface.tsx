'use client'

// GlassSurface — which glass the kit's components are made of. The look only: a component moves,
// answers the keyboard and is used in the same way on either.
//
//   <GlassButton surface="frosted">Save</GlassButton>                // this one
//   <GlassSurfaceProvider surface="frosted">…</GlassSurfaceProvider> // everything inside
//
// `hybrid` is what the components are made of when nobody says (DEFAULT_SURFACE). One that is given
// a `tint`, `blur` or `optics` is `liquid` then: those are that glass's.
//
// `liquid` is the kit's own glass: clear, bent deep at the rim, lit from the side.
// `frosted` is a soft, milky glass: what lies behind is blurred, its tones are drawn towards
// white (black on a dark page), and the light comes from straight above.
// `hybrid` is `frosted` with a brighter light on its rim, which comes from the side the pointer is
// on; what is behind it is blurred as `frosted` blurs it, to the very edge. On a dark page it is darker.
// The lens that moves over Tabs is the clear glass of `liquid`, that of Tab Bar is `frosted`'s
// (its `lens` says otherwise), and on a dark page the light on the glass is that of `liquid`, and a Card is its Card, line and all.
//
// A Card can also be `clear`: no frost and no tone at all, only the bend, a split of the colours
// at the rim, and the light. It is the other material of the same source, and what a Card may be
// told about either is a GlassLook.
//
// `frosted` is the regular material of moerat's Liquid Glass (https://github.com/unzoid/liquid-glass,
// `core/material.ts` and its shaders at 918891d): the numbers below are its own, taken as they
// stand, and so is the way the engine draws them (`faceGlass` in engine.ts). It builds on
// ktiays's UiUi and IPR. Do not tune them casually. Its notice:
//
//   MIT License
//   Copyright (c) 2026 Glass HQ
//   Copyright (c) 2026 unzoid
//   Copyright (c) 2026 ktiays (UiUi)
//   Copyright (c) 2025-2026 ktiays (IPR)
//   Copyright (c) 2024-Present ktiays (Respring)
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//   and associated documentation files (the "Software"), to deal in the Software without
//   restriction, including without limitation the rights to use, copy, modify, merge, publish,
//   distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//   Software is furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or
//   substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
//   BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
//   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { createContext, useContext, type ReactNode } from 'react'

import { clamp, lerp, type GlassFace, type GlassLens, type Rgb } from './engine'

export type GlassSurface = 'liquid' | 'frosted' | 'hybrid'

/** How `frosted` and `clear` glass is made, beyond its surface (GlassCard's props of the same names). */
export type GlassLook = {
  /** Frosted glass, from 0 (more of what is behind shows through, sharper) to 1 (frostier, flatter). 0.5 is the material as it is. */
  amount?: number
  /** Coloured glass: any CSS colour. Its opacity is how strongly it colours. */
  color?: string
  /** It answers what is behind it (glass-adapt.ts), so what sits on it stays readable. */
  adaptive?: boolean
}

/** What a component that takes a `surface` is made of when nobody says. A bare GlassLayer is `liquid` then. */
export const DEFAULT_SURFACE: GlassSurface = 'hybrid'

const SurfaceContext = createContext<GlassSurface | null>(null)

/** The glass of every component inside it that does not say its own. */
export function GlassSurfaceProvider({ surface, children }: { surface: GlassSurface; children?: ReactNode }) {
  return <SurfaceContext.Provider value={surface}>{children}</SurfaceContext.Provider>
}

/** A component's surface: its own `surface`, the nearest provider's, or `otherwise`. */
export function useGlassSurface(own?: GlassSurface, otherwise: GlassSurface = 'liquid'): GlassSurface {
  const around = useContext(SurfaceContext)
  return own ?? around ?? otherwise
}

/** Lengths in CSS px, the rest shares. `lift`, `gain` and `curve` are the face's tone. */
export const FROSTED = {
  frost: 10,
  light: { gamma: 1.4, lift: 128 / 255, gain: 0.55, curve: 0.06, saturation: 1.2, shine: 0.198, sheen: 0.099, hairline: 0.38, hairlineCap: 0.3 },
  dark: { gamma: 0.8, lift: 30 / 255, gain: 0.83, curve: 0.405, saturation: 1.3, shine: 0.275, sheen: 0.0825, hairline: 0.46, hairlineCap: 0 },
  /** The drop shadow: how far down, its deviation and its strength, under a control, a panel and glass that floats. */
  shadow: {
    control: { y: 7, sigma: 2.2, alpha: 0.012 },
    panel: { y: 8, sigma: 12, alpha: 0.06 },
    floating: { y: 8, sigma: 24, alpha: 0.12 },
    floatingDark: { y: 8, sigma: 24, alpha: 0.18 },
  },
}

/** `clear`, where it is not `frosted`: how wide its bend is (a share of the shorter side), how far it pulls at most, how far the colours part, and its light. */
export const CLEAR = { bezel: 0.36, pull: 1.3, split: 0.22, light: { shine: 0.165, sheen: 0.099, hairline: 0.34, hairlineCap: 0.3 }, dark: { shine: 0.22, sheen: 0.0825, hairline: 0.34, hairlineCap: 0 } }

/** The labels a strong colour calls for, whatever is behind it: light ones on a dark or vivid colour, dark ones on a pale one; null for a faint colour, or one between the two. */
export function labelsOn(color: Rgb, alpha: number): 'light' | 'dark' | null {
  if (alpha < 0.45) return null
  const luma = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]
  return luma < 0.52 ? 'light' : luma > 0.78 ? 'dark' : null
}

/** The frame of a frosted Card, for glass with a look of its own (a Dialog, the list that opens out of a Select): the light on its rim and the line outside it. */
export function frameOf(dark: boolean, body = 1): NonNullable<GlassLens['frame']> {
  const { shine, sheen, hairline, hairlineCap } = dark ? FROSTED.dark : FROSTED.light
  return { shine, sheen, hairline, hairlineCap, body }
}

/** `hybrid`, over `frosted`: how much its light follows the pointer, and how much brighter that light is. On a dark page its body stays darker over bright colour, so that white text reads there (4.5:1). */
export const HYBRID = { follow: 1, shine: 1.5, dark: { gain: 0.62, curve: 0.34 } }

/**
 * What opens over a dark page (a menu, a popover, a toast, a dialog, an accordion) is tinted so that it
 * is the colour of the controls it opens from. It is a flat tint, not a face: this grey at this cover
 * shows a dark page as light as `hybrid`'s dark face does, and a white one dark enough for white text
 * (4.5:1). Beside `liquid` controls, whose dark tint is black, it is black.
 */
export const PANEL_DARK = {
  controls: { color: '#333333', rgb: [0.2, 0.2, 0.2] as Rgb, tint: 0.7 },
  liquid: { color: '#000000', rgb: [0, 0, 0] as Rgb, tint: 0.6 },
}
export type GlassPanelDark = (typeof PANEL_DARK)['controls']

/** The dark tint of a surface that opens over the page, by the glass the controls around it are made of. */
export function usePanelDark(): GlassPanelDark {
  return useGlassSurface(undefined, DEFAULT_SURFACE) === 'liquid' ? PANEL_DARK.liquid : PANEL_DARK.controls
}

/** The face of glass this large. `amount`: GlassLook.amount, on `frosted`. `floating`: it stands off the page (a tab bar), and casts the deeper shadow. */
export function faceOf(surface: Exclude<GlassSurface, 'liquid'> | 'clear', width: number, height: number, dark: boolean, floating = false, amount = 0.5): GlassFace {
  const tone = dark ? FROSTED.dark : FROSTED.light
  const shorter = Math.max(1, Math.min(width, height))
  const panel = clamp((shorter - 64) / 96)
  const { control, panel: wide, floating: high, floatingDark } = FROSTED.shadow
  const hybrid = surface === 'hybrid'
  const bare = surface === 'clear'
  // More or less of the material than it has as it is: its frost, its lift on a light page, its range and its saturation.
  const more = surface === 'frosted' ? clamp(amount) - 0.5 : 0
  const range = 1 - (dark ? 0.3 : 0.5) * more
  const made = !more ? tone : { ...tone, lift: dark ? tone.lift : clamp(tone.lift * (1 + 0.5 * more)), gain: tone.gain * range, curve: tone.curve * range, saturation: tone.saturation * (1 - 0.4 * more) }
  return {
    ...made,
    ...(more ? { frost: FROSTED.frost * (1 + 0.8 * more) } : undefined),
    ...(bare ? { frost: 0, lift: 0, gain: 1, curve: 0, saturation: 1, split: CLEAR.split } : undefined),
    ...(hybrid && dark ? HYBRID.dark : undefined),
    shine: tone.shine * (hybrid ? HYBRID.shine : 1),
    ...(bare ? (dark ? CLEAR.dark : CLEAR.light) : undefined),
    dark,
    follow: hybrid && !dark ? HYBRID.follow : undefined,
    // On a dark page the light is the kit's own, and the face draws no line around itself.
    ...(hybrid && dark ? { kitLight: 0.6, hairline: 0 } : undefined),
    bezel: Math.min(20, shorter * (bare ? CLEAR.bezel : 0.25)),
    pull: Math.min(bare ? CLEAR.pull : 1, 120 / shorter),
    shadow: floating
      ? dark
        ? floatingDark
        : high
      : { y: lerp(control.y, wide.y, panel), sigma: lerp(control.sigma, wide.sigma, panel), alpha: lerp(control.alpha, wide.alpha, panel) },
  }
}
