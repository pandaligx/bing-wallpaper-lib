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
| `--lg-corner-shape` | The shape of every corner: `round`, the default, or `squircle`. |

## Stretch and squash

Pressed and dragged, glass stretches along the drag, squashes across it and follows the pointer a little. `--lg-press-stretch` turns that off or on. It has two values, and no in-between:

| Value | What it does |
| --- | --- |
| `normal` | The default: a drag stretches and squashes pressed glass. |
| `none` | Pressed glass keeps its shape and its place. It still lights up and grows under the press. |

It reaches everything that answers a press this way: `Button`, `Toolbar`, `Stepper`, interactive `Glass` and a menu's card. Set it on `:root` for the whole app:

```css
:root {
  --lg-press-stretch: none;
}
```

## Corners

Corners are round. For squircles, set `--lg-corner-shape` to `squircle`, on `:root` for the whole app or on any ancestor for what's inside:

```css
:root {
  --lg-corner-shape: squircle;
}
```

The glass's edge, the light on its rim and its bend follow the shape. For one piece of glass, set CSS's `corner-shape` on it instead.

- It works in Chrome and Edge 139 and Safari 27.3. Other browsers keep corners round, so it's safe to set everywhere.
- Set it in a stylesheet. Glass reads its shape when it's drawn, and takes a later change only when it next renders or changes size.
- Don't fake a squircle with `clip-path` or a mask: the rim's light and the shadow are cut off with it.

## Refraction

Glass bends what's behind it. To turn that off, put `data-glisse-refraction="off"` on any ancestor, `<html>` for the whole app:

```html
<html data-glisse-refraction="off">
```

The glass keeps its frost, its tint and the light on its rim. Remove the attribute, or set it to `"on"`, to turn bending back on; the nearest one above the glass decides, and it can change at any time. Menus and other cards that open over the page are outside your containers, so set it on `<html>` to reach them.

In Chromium, bending is most of what glass costs. Turn it off for a page with a lot of large glass that runs slowly. Don't set `--lg-glass-bend: 0` for this: the glass still does the work of bending.

## Colours

| Property | What it sets |
| --- | --- |
| `--lg-fill` | The accent colour of filled buttons and sliders. |
| `--lg-on` | A switch's track when on. |
| `--lg-off` | A switch's track when off. |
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
