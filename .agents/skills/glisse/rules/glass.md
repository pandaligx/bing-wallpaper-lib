# Glass & Backdrops

## Contents

- Glass needs something behind it
- Mark the backdrop with data-glisse-backdrop
- Serve backdrop media same-origin or with CORS
- Glass takes its shape from border-radius
- Don't wrap controls in Glass
- Regular or clear
- Interactive glass

---

## Glass needs something behind it

Liquid Glass is defined by what it does to what's behind it: it bends it at the rim and frosts it. Over a flat, plain page there is nothing to bend, and glass reads as a faint outline. Place glass over a photo, video, map, a colourful gradient, or content that scrolls under it.

**Incorrect:**

```tsx
<body style={{ background: "#fff" }}>
  <Glass style={{ borderRadius: 24, padding: 16 }}>Now playing</Glass>
</body>
```

**Correct:**

```tsx
<div style={{ position: "relative" }}>
  <img data-glisse-backdrop="" src="/album-art.jpg" alt="" />
  <Glass style={{ position: "absolute", inset: "auto 16px 16px", borderRadius: 24, padding: 16 }}>Now playing</Glass>
</div>
```

---

## Mark the backdrop with data-glisse-backdrop

Add `data-glisse-backdrop` to the image, video, canvas or container behind your glass, and glass above it bends it in every browser. With nothing marked, Chromium bends the live page, and other browsers (Safari, Firefox) show the frost and the lit rim without the bend.

**Incorrect:**

```tsx
<div className="hero">
  <video src="/hero.mp4" autoPlay muted loop />
  <Toolbar aria-label="Player" items={items} />
</div>
```

**Correct:**

```tsx
<div className="hero">
  <video data-glisse-backdrop="" src="/hero.mp4" autoPlay muted loop />
  <Toolbar aria-label="Player" items={items} />
</div>
```

The attribute takes no value; in JSX write `data-glisse-backdrop=""`.

---

## Serve backdrop media same-origin or with CORS

Glisse reads a marked backdrop's pixels. A cross-origin image or video without CORS can't be read, so the glass loses its bend.

**Incorrect:**

```tsx
<img data-glisse-backdrop="" src="https://cdn.example.com/photo.jpg" alt="" />
```

**Correct:**

```tsx
// Same origin…
<img data-glisse-backdrop="" src="/photo.jpg" alt="" />

// …or a CDN that sends Access-Control-Allow-Origin, requested anonymously.
<img data-glisse-backdrop="" src="https://cdn.example.com/photo.jpg" crossOrigin="anonymous" alt="" />
```

---

## Glass takes its shape from border-radius

Glass reads its corner radius from its computed style and bends its rim to match. Set it with `style` or a class. A circle is a lens.

**Incorrect:**

```tsx
<div style={{ borderRadius: 24, overflow: "hidden" }}>
  <Glass>…</Glass>
</div>

<Glass style={{ clipPath: "circle(50%)" }} />
```

**Correct:**

```tsx
<Glass style={{ borderRadius: 24, padding: 16 }}>…</Glass>

// A lens.
<Glass style={{ width: 120, height: 120, borderRadius: "50%" }} />
```

---

## Don't wrap controls in Glass

Every Glisse control is already glass. Wrapping one in `Glass` stacks a second pane behind it, which Liquid Glass isn't designed for. To group controls on one piece of glass, use the component made for it.

**Incorrect:**

```tsx
<Glass style={{ borderRadius: 999 }}>
  <Button>Share</Button>
</Glass>
```

**Correct:**

```tsx
<Button>Share</Button>

// Several buttons on one piece of glass: a Toolbar group.
<Toolbar aria-label="Edit" items={[[{ label: "Undo", icon: <UndoIcon /> }, { label: "Redo", icon: <RedoIcon /> }]]} />
```

---

## Regular or clear

`variant="regular"` frosts what's behind it, so what's on it reads over anything. `variant="clear"` lets what's behind it through, bent at the rim but hardly softened: use it over pictures and video, with bold content on it. Left out, `variant` is the glass every Glisse control is made of.

**Incorrect:**

```tsx
// Small body text on clear glass over a busy photo is unreadable.
<Glass variant="clear" style={{ borderRadius: 16, padding: 12 }}>
  <p style={{ fontSize: 12 }}>Taken on 12 March at Lisbon, with a 35mm lens at f/2.</p>
</Glass>
```

**Correct:**

```tsx
<Glass variant="regular" style={{ borderRadius: 16, padding: 12 }}>
  <p style={{ fontSize: 12 }}>Taken on 12 March at Lisbon, with a 35mm lens at f/2.</p>
</Glass>

<Glass variant="clear" style={{ borderRadius: 999, padding: "8px 14px" }}>
  <strong>Live</strong>
</Glass>
```

---

## Interactive glass

`interactive` makes glass answer a press as a control's glass does: it lights up under the pointer, grows, and flexes after a drag. Use it for glass the user presses or drags (a draggable lens, a custom tappable card), not for static panels.

```tsx
<Glass interactive role="button" tabIndex={0} onClick={open} style={{ borderRadius: 24, padding: 16 }}>
  Open album
</Glass>
```

For an ordinary action, use `Button` instead: it is already interactive glass with focus, keyboard and loading handled.
