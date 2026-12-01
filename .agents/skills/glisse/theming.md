# Theming

Every colour and every property of the glass is a CSS custom property. Set them on any ancestor: `:root` for the whole app, or a container to theme one area.

```css
.toolbar {
  --lg-fill: #ff2d55;
  --lg-glass: rgb(255 255 255 / 0.2);
  --lg-glass-dispersion: 1;
}
```

In JSX, custom properties go in `style` with a cast:

```tsx
<div style={{ "--lg-fill": "#ff2d55" } as React.CSSProperties}>…</div>
```

## The glass

| Property | What it sets |
| --- | --- |
| `--lg-glass` | The glass's tint. |
| `--lg-blur` | How far glass frosts its backdrop, in px. |
| `--lg-glass-bend` | How far the rim bends, as a share of the bevel's width. Below 0 it bends the other way, squeezing the picture at the rim as a magnifying glass does. |
| `--lg-glass-depth` | Over a picture, the bevel's width as a share of half the glass's shorter side. At 1 the glass is a dome: a lens. `Glass` only; the controls' lenses are tuned. |
| `--lg-glass-dispersion` | How far the rim splits colours. 0 turns it off. |
| `--lg-glass-zoom` | Over a picture, how much the glass magnifies it about its centre. 1 by default. `Glass` only. |
| `--lg-rim-shine` | How bright the light on the rim is, from 0 to 1. |

## Colours

| Property | What it sets |
| --- | --- |
| `--lg-fill` | The accent colour of filled buttons and sliders. |
| `--lg-on` | A switch's colour when on. |
| `--lg-destructive` | The colour of destructive actions. |
| `--lg-foreground` | Text and icons on glass. |

## Sidebar

| Property | What it sets |
| --- | --- |
| `--lg-sidebar-width` | Its width when open. 240px by default. |
| `--lg-sidebar-width-icon` | Its width when collapsed to icons. 50px by default. |
| `--lg-sidebar-glass` | Its glass's colour. |
| `--lg-sidebar-selection` | The selected row's background, such as the accent colour in Settings. |

Set only the properties listed here. The stylesheet uses many other `--lg-*` properties internally; they aren't part of the API and may change between versions.

## Dark mode

Glass follows the system's appearance (`prefers-color-scheme`). To set it yourself, put `data-theme="light"` or `data-theme="dark"` on any ancestor:

```html
<html data-theme="dark">
```

## Accessibility preferences

Glass turns opaque under `prefers-reduced-transparency` and `prefers-contrast: more`, and its springs settle at once under `prefers-reduced-motion`. Nothing to configure.

## Right to left

Components follow the writing direction: `Menu`'s `align="end"` is the right edge, and the left where text runs right to left; `Sidebar`'s `side="start"` is the left edge in a left-to-right page. Set `dir="rtl"` on an ancestor and leave the components' sides as `start`/`end`.
