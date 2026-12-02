# Styling

## Contents

- className and style are for layout
- Don't size or colour icons inside components
- Heights come from size
- Tint with tint, accent with --lg-fill
- Dark mode follows the system
- No CSS import or provider needed

---

## className and style are for layout

Every component passes `className`, `style` and `ref` to its element. Use them to place, size the width of, and space components. Don't restyle the glass itself (background, border, shadow, backdrop-filter): Glisse draws those, and an override flattens the material. To change the look, set the `--lg-*` custom properties ([theming.md](../theming.md)).

**Incorrect:**

```tsx
<Glass style={{ background: "rgba(255,255,255,0.3)", backdropFilter: "blur(30px)", border: "1px solid white", boxShadow: "0 8px 32px #0003" }}>…</Glass>

<Button className="bg-blue-500 text-white rounded-md h-12">Continue</Button>
```

**Correct:**

```tsx
<Glass style={{ borderRadius: 24, padding: 16, width: 280, "--lg-glass": "rgb(255 255 255 / 0.2)" } as React.CSSProperties}>…</Glass>

<Button variant="filled" size="lg" style={{ width: "100%" }}>Continue</Button>
```

---

## Don't size or colour icons inside components

Pass icons as elements through `icon` (or as children where a component takes them, as `SidebarMenuButton` does). Glisse sizes them (20px in a button) and colours them from the text colour. Draw SVG icons with `currentColor` and leave off width, height and colour classes. Glisse ships no icon set; any SVG or icon library works.

**Incorrect:**

```tsx
<Button icon={<PlusIcon width={16} height={16} color="#007aff" />}>New</Button>
<Button><img src="/plus.svg" className="w-4 h-4" /> New</Button>
```

**Correct:**

```tsx
const PlusIcon = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

<Button icon={<PlusIcon />}>New</Button>
```

---

## Heights come from size

`Button`, `Input`, `SearchField`, `Select`, `Stepper`, `SegmentedControl` and `Combobox` take `size="sm" | "md" | "lg"`: 28, 32 or 40 px. Inside a `Modal`, they take the modal's `size` unless they set their own. `Spinner`'s `size` is its width: 16, 20 or 32 px.

**Incorrect:**

```tsx
<Input style={{ height: 44 }} aria-label="Email" />
<Button className="h-7 px-2 text-xs">Edit</Button>
```

**Correct:**

```tsx
<Input size="lg" aria-label="Email" />
<Button size="sm">Edit</Button>
```

---

## Tint with tint, accent with --lg-fill

- `Glass`'s `tint` colours the glass and still shows what's behind it.
- `Button`'s `tint` colours a glass button's label, or a filled button's fill.
- `--lg-fill` is the accent colour of filled buttons and sliders; `--lg-on` is a switch's track when on and `--lg-off` its track when off; `--lg-destructive` is the colour of destructive actions. Set them on any ancestor to theme a whole area.

**Incorrect:**

```tsx
<Button variant="filled" style={{ background: "#ff2d55" }}>Follow</Button>
<Switch className="[&[aria-checked=true]]:bg-pink-500" aria-label="Notify" />
```

**Correct:**

```tsx
<Button variant="filled" tint="#ff2d55">Follow</Button>

<section style={{ "--lg-fill": "#ff2d55", "--lg-on": "#ff2d55" } as React.CSSProperties}>
  <Button variant="filled">Follow</Button>
  <Switch aria-label="Notify" />
</section>
```

---

## Dark mode follows the system

Glass follows `prefers-color-scheme`. To set the appearance yourself, put `data-theme="light"` or `data-theme="dark"` on any ancestor, such as `<html>`. Don't add `dark:` classes or media queries to recolour the components.

**Incorrect:**

```tsx
<Glass className="bg-white/30 dark:bg-black/30">…</Glass>
```

**Correct:**

```tsx
<html data-theme="dark">…</html>

// Or for one area only.
<div data-theme="light">
  <Toolbar aria-label="Editor" items={items} />
</div>
```

If the app already toggles a `dark` class, mirror it to `data-theme` on the same element.

---

## No CSS import or provider needed

Importing from `"glisse"` inserts the stylesheet once, first in `<head>`, so the app's CSS comes after it and wins ties. There is no provider to wrap the app in and no Tailwind plugin.

In a server-rendered app (Next.js and the like), also import `glisse/styles.css` once in the root layout so the controls are styled in the first paint, before hydration inserts the stylesheet:

```tsx
// app/layout.tsx
import "glisse/styles.css";
```

The bundle is marked `"use client"`, so Glisse components can be rendered straight from server components; a file that holds their state (`useState` for `open`, `value`) needs its own `"use client"`.
