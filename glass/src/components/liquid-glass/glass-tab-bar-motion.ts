// The motion of GlassTabBar: the selection that lifts into a lens under a press, follows a drag,
// thins and lengthens with its speed and lands on a tab, and the bar that swells under the press
// and stretches after a pointer that leaves it. No drawing here: numbers in, numbers out.
//
// The laws and their numbers are those of moerat's Liquid Glass (https://github.com/unzoid/liquid-glass,
// its `motion/lens.ts`, `lift.ts`, `deform.ts` and `press.ts`), taken as they stand and written on
// this kit's springs; ours is only that a pointer past an end chooses the tab at that end, however
// fast it got there. Do not tune them casually. Its notice:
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

import { clamp, stepSpring, type Spring } from './engine'

/** A spring as its period (seconds) and its damping (1 = no bounce), as the numbers below are given. */
type Period = { response: number; damping: number }

export const TAB_BAR = {
  /** The selection landing on a tab, following a drag, and taking the width of its tab. */
  settle: { response: 0.4, damping: 0.85 },
  follow: { response: 0.2, damping: 0.85 },
  size: { response: 0.25, damping: 1 },
  /** Lifted, the lens is this much wider and taller than the resting pill (px), and magnifies by this much. */
  lift: 16,
  magnify: 0.16,
  /** Rising, and going down again; the glass clears and fades with `rise` and `fade`. */
  rise: { response: 0.25, damping: 1 },
  fade: { response: 0.4, damping: 1 },
  /** Up for this long (seconds) at the least, however short the press. */
  hang: 0.22,
  /** Let go, the lens stays up until it is this near its tab (px). */
  near: 8,
  /** The furthest a pull takes the bar (px), whichever way. */
  pull: 32,
}

/** The bar's swell and pull, by its size: longer bars swell less, taller ones are heavier. */
function weigh(w: number, h: number) {
  const long = Math.max(w, h)
  const small = long < 120
  const t = small ? 0 : clamp((Math.min(w, h) - 44) / 116)
  const s = small ? 0 : clamp((long - 44) / 116)
  return {
    scale: long > 0 ? 1 + (16 - 12 * t) / long : 1,
    threshold: small ? 2000 : 6000 + 18000 * t,
    hold: { response: 0.262 + 0.052 * s, damping: 0.625 },
    release: { response: 0.4 - 0.04 * s, damping: 0.375 + 0.225 * s },
  }
}

const spring = (x = 0): Spring => ({ x, v: 0 })
/** `unit`: how many px one of the spring's own units is on screen. Within a hundredth of a px, and nearly still, it rests. */
const step = (s: Spring, target: number, { response, damping }: Period, dt: number, unit = 1) => {
  const moving = stepSpring(s, target, { omega: (2 * Math.PI) / response, zeta: damping }, dt)
  if (!moving || Math.abs(s.x - target) * unit >= 0.01 || Math.abs(s.v) * unit >= 0.2) return moving
  s.x = target
  s.v = 0
  return false
}

/** Past `low` and `high` a value goes on only a little further, and ever less. */
function soft(x: number, low: number, high: number) {
  const edge = clamp(x, low, high)
  const tail = (high - low) / 3
  return tail > 0 ? edge + tail * Math.tanh((0.55 * (x - edge)) / tail) : edge
}

/** The lens gives way to its own speed: speeding up it lengthens and thins, slowing down it gathers. */
function createFlex() {
  const width = spring(1)
  const height = spring(1)
  const drift = spring()
  let at: number | null = null
  let speed = 0
  let change = 0
  let sampled = false
  let since = 0
  // Where the three are on their way to, worked out at the end of the frame before.
  let to = { w: 1, h: 1, x: 0, by: { response: 0.444, damping: 0.56 } }
  const reset = () => {
    at = null
    sampled = false
    speed = change = since = 0
    width.x = height.x = 1
    drift.x = width.v = height.v = drift.v = 0
    to = { ...to, w: 1, h: 1, x: 0 }
  }
  return {
    width,
    height,
    drift,
    reset,
    /** `x`: the lens's centre on the page; `w`, `h`: the size it is on its way to. */
    step(dt: number, x: number, w: number, h: number) {
      since += dt
      const drawn = x + drift.x * width.x
      if (at === null || since > 0.05 + 1e-9) {
        sampled = false
        at = drawn
        speed = change = since = 0
      } else if (since >= 0.4 / 120) {
        const next = at + 0.3 * (drawn - at)
        const weight = sampled ? 0.3 : 1
        const now = speed + weight * ((next - at) / since - speed)
        change += weight * ((Math.abs(now) - Math.abs(speed)) / since - change)
        speed = now
        at = next
        sampled = true
        since = 0
      }
      const a = step(width, to.w, to.by, dt, w)
      const b = step(height, to.h, to.by, dt, h)
      const c = step(drift, to.x, to.by, dt)
      const t = clamp((Math.min(w, h) - 37) / 33)
      const room = 10 + 90 * t
      const low = 0.9 - 0.15 * t
      const high = 1.1 + 0.05 * t
      const push = Math.abs(change) < 0.001 ? 0 : change / (2000 + 500 * t)
      const widest = Math.min(high, 1 + room / w)
      const thinnest = Math.max(low, 1 - room / h)
      const sx = soft(1 + push * (widest - 1), Math.max(low, 1 - room / w), widest)
      const sy = soft(1 + push * (thinnest - 1), thinnest, Math.min(high, 1 + room / h))
      to = { w: sx, h: sy, x: (((1 - sx) * w) / 2) * (speed < -0.001 ? -1 : 1), by: { response: 0.444 + 0.056 * t, damping: 0.56 + 0.34 * t } }
      return a || b || c || Math.abs(sx - width.x) > 1e-4 || Math.abs(sy - height.x) > 1e-4
    },
  }
}

/** A tab's resting pill along the bar (px from the bar's left): its centre and width. */
export type TabSlot = { x: number; w: number; off?: boolean }
export type TabBarSize = { w: number; h: number; slots: readonly TabSlot[] }

export type TabBarFrame = {
  /** The bar: how far it has been pulled (px) and its scale each way. */
  bar: { x: number; y: number; sx: number; sy: number }
  /** The selection, in the bar's own px: its centre along the bar, its width, and how much taller than the resting pill (px) and × that it is. */
  lens: { x: number; w: number; grow: number; sy: number }
  /** How far the glass is up (0–1), and its size with it. */
  up: number
  size: number
  moving: boolean
}

export function createTabBarMotion(size: TabBarSize, selected: number) {
  let at = size
  let index = selected
  const centre = (i: number) => at.slots[i]?.x ?? at.w / 2
  const x = spring(centre(index))
  const w = spring(at.slots[index]?.w ?? at.h)
  let goal = x.x
  let wide = w.x
  let how: Period = TAB_BAR.settle

  // The glass going up and down.
  const lift = spring()
  const clear = spring()
  let raised = false
  let raisedFor = 0
  let lowering = false
  /** Let go away from its tab: the lens stays up until it is nearly there. */
  let arriving = false
  const flex = createFlex()
  let bending = false

  // The bar under the press.
  let weight = weigh(at.w, at.h)
  const grow = spring(1)
  const pullX = spring()
  const pullY = spring()
  const strain = spring()
  let to = { grow: 1, x: 0, y: 0, strain: 0 }

  let hold: { index: number; from: { x: number; y: number }; over: number; dragged: boolean } | null = null

  /** The tab at a point along the bar; the chosen one keeps what it shares with its neighbours. */
  const tabAt = (px: number) => {
    const inside = (s?: TabSlot) => !!s && px >= s.x - s.w / 2 && px < s.x + s.w / 2
    return inside(at.slots[index]) ? index : at.slots.findIndex(inside)
  }
  /** The tab nearest to a point, for a pointer that has left the bar. */
  const nearest = (px: number) => at.slots.reduce((best, s, i) => (Math.abs(s.x - px) < Math.abs(centre(best) - px) ? i : best), 0)
  const travel = (i: number, target: number, by: Period) => {
    goal = target
    wide = at.slots[i]?.w ?? wide
    how = by
  }
  const pullTo = (p: { x: number; y: number }) => {
    if (!hold) return
    const { from } = hold
    // Within the bar only a quarter of the way counts; past its edge, all of it.
    const along = (now: number, start: number, length: number) => {
      const way = now - start
      const inside = clamp(now, 0, length) - clamp(start, 0, length)
      return Math.sign(way) * Math.min(TAB_BAR.pull / Math.max(1, length), (Math.abs(way) - 0.75 * Math.abs(inside)) / weight.threshold)
    }
    const dx = along(p.x, from.x, at.w)
    const dy = along(p.y, from.y, at.h)
    to = { grow: weight.scale, x: dx * at.w, y: dy * at.h, strain: Math.abs(dx) - Math.abs(dy) }
  }

  return {
    get selected() {
      return index
    },
    get held() {
      return !!hold
    },
    /** The tab under the pointer that holds the bar, or the chosen one. */
    get over() {
      return hold ? hold.over : index
    },
    /** New measurements: at rest, the selection is simply there. */
    layout(next: TabBarSize) {
      at = next
      weight = weigh(at.w, at.h)
      if (!hold) travel(index, centre(index), TAB_BAR.settle)
    },
    /** The bar is still: put everything where it rests. */
    rest(i: number) {
      index = i
      travel(i, centre(i), TAB_BAR.settle)
      x.x = goal
      w.x = wide
      x.v = w.v = 0
    },
    press(p: { x: number; y: number }) {
      const i = tabAt(p.x)
      if (i < 0 || at.slots[i].off) return false
      arriving = lowering = false
      hold = { index: i, from: p, over: i, dragged: false }
      pullTo(p)
      travel(i, centre(i), TAB_BAR.settle)
      raised = true
      raisedFor = 0
      return true
    },
    move(p: { x: number; y: number }) {
      if (!hold) return
      const way = p.x - hold.from.x
      const next = tabAt(p.x)
      hold.over = next >= 0 ? next : nearest(p.x)
      pullTo(p)
      if (way === 0 && !hold.dragged) return
      hold.dragged = true
      const half = (at.slots[hold.over]?.w ?? wide) / 2
      travel(hold.over, clamp(centre(hold.index) + way, half, Math.max(half, at.w - half)), TAB_BAR.follow)
    },
    /** Let go: the selection lands on the tab under the pointer, or (`choose` false) goes back. The tab it lands on. */
    release(choose: boolean) {
      if (!hold) return index
      const { over } = hold
      hold = null
      to = { grow: 1, x: 0, y: 0, strain: 0 }
      if (choose && at.slots[over] && !at.slots[over].off) index = over
      travel(index, centre(index), TAB_BAR.settle)
      arriving = Math.abs(x.x - goal) >= TAB_BAR.near
      lowering = !arriving
      return index
    },
    /** Chosen from outside (a key, a controlled value): the pill slides there, and stays a pill. */
    select(i: number) {
      if (hold || i === index) return
      index = i
      travel(i, centre(i), TAB_BAR.settle)
    },
    step(dt: number): TabBarFrame {
      const a = step(x, goal, how, dt)
      const b = step(w, wide, TAB_BAR.size, dt)
      if (arriving && Math.abs(x.x - goal) < TAB_BAR.near) {
        arriving = false
        lowering = true
      }
      raisedFor += dt
      if (lowering && raisedFor >= TAB_BAR.hang) raised = lowering = false
      const c = step(lift, raised ? 1 : 0, TAB_BAR.rise, dt, TAB_BAR.lift)
      const d = step(clear, raised ? 1 : 0, raised ? TAB_BAR.rise : TAB_BAR.fade, dt, 2)
      const by = hold ? weight.hold : weight.release
      const e = step(grow, to.grow, by, dt, at.w)
      const f = step(pullX, to.x, by, dt)
      const g = step(pullY, to.y, by, dt)
      const h = step(strain, to.strain, by, dt, at.w)
      const sx = Math.max(0.01, grow.x + strain.x)
      const sy = Math.max(0.01, grow.x - strain.x)
      // (On until the lens has its own shape back: let go of sooner, it would snap to it.)
      if (raised || c || d || bending) bending = flex.step(dt, at.w / 2 + pullX.x * sx + (x.x - at.w / 2) * sx, wide + (raised ? TAB_BAR.lift : 0), at.h - 8 + (raised ? TAB_BAR.lift : 0))
      else flex.reset()
      return {
        bar: { x: pullX.x * sx, y: pullY.x * sy, sx, sy },
        lens: { x: x.x + flex.drift.x * flex.width.x, w: (w.x + TAB_BAR.lift * lift.x) * flex.width.x, grow: TAB_BAR.lift * lift.x, sy: flex.height.x },
        up: clamp(clear.x),
        size: lift.x,
        moving: a || b || c || d || e || f || g || h || bending || arriving || lowering || !!hold,
      }
    },
  }
}
