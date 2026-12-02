---
name: glisse
description: Builds React UI with Glisse, a faithful implementation of Apple's Liquid Glass for the web — glass surfaces, buttons, switches, sliders, segmented controls, tab bars, menus, sheets, dialogs, modals, sidebars, toolbars and form controls. Applies when a project depends on `glisse`, imports from "glisse", or asks for Liquid Glass, iOS 26 / macOS Tahoe style, or Apple-style glass UI in React. Covers choosing components, composing them, controlled state, theming with --lg-* custom properties, backdrops, dark mode and accessibility.
---

# Glisse

Glisse is Apple's Liquid Glass for the web: React components whose glass bends, frosts and lights what's behind it. Every control is made of the same material as the `Glass` component. Docs with live examples: https://glisse.kelvinzhang.ca (each component at `/docs/components/<slug>`, e.g. `/docs/components/tab-bar`).

## Setup

```sh
npm install glisse
```

```tsx
import { Button, Switch } from "glisse";
```

- **Styles come with the components.** Importing `glisse` inserts its stylesheet once, first in `<head>`, so the app's own CSS wins ties. No CSS import, provider or Tailwind plugin is needed.
- **Server rendering:** the bundle is marked `"use client"`, so components can be used directly from Next.js server components. To have the styles in the first paint before hydration, also import `glisse/styles.css` once in the root layout.
- Requires React 18 or later.

## Principles

1. **Use Glisse's components before building glass yourself.** A bar of buttons is a `Toolbar`; a picker of 2–5 options is a `SegmentedControl`; a sheet from the bottom is a `Sheet`. Reach for `Glass` only for surfaces no component covers (a card, a caption, a lens).
2. **Glass needs something behind it.** Liquid Glass bends and frosts what's under it. Over a flat white page it reads as a faint outline. Put it over a picture, video, map, scrolling content or a colourful background. → [glass.md](./rules/glass.md)
3. **Configure with props and items, not markup.** Most components take an `items` array (`TabBar`, `SegmentedControl`, `Menu`, `ContextMenu`, `Toolbar`, `Select`, `RadioGroup`, `Combobox`) rather than child item components.
4. **Theme with `--lg-*` custom properties**, not by overriding the components' CSS. → [theming.md](./theming.md)

## Critical Rules

These rules are **always enforced**. Each links to a file with Incorrect/Correct code pairs.

### Glass & backdrops → [glass.md](./rules/glass.md)

- **Mark what's behind the glass with `data-glisse-backdrop`** (an `img`, `video`, `canvas` or container). Then the glass bends it in every browser. Unmarked, only Chromium bends the live page; other browsers show frost and the lit rim without the bend.
- **Backdrop images and video must be same-origin, or CORS-enabled with `crossOrigin="anonymous"`.** Glisse reads their pixels.
- **Glass takes its shape from `border-radius`.** Set the radius (via `style` or `className`); a circle (`borderRadius: "50%"`) makes a lens. Don't fake the shape with `clip-path` or a wrapper with `overflow: hidden`.
- **Don't wrap controls in `Glass`.** `Button`, `Switch`, `TabBar`, `Toolbar` etc. are already glass.
- **`variant="clear"` is for over pictures and video, with bold content on it.** `regular` frosts, so its content reads over anything.

### State & events → [composition.md](./rules/composition.md)

- **There is no `onChange`.** Controls use `onValueChange` (`Slider`, `Input`, `SearchField`, `SegmentedControl`, `TabBar`, `Select`, `RadioGroup`, `Stepper`, `Combobox`, `Sidebar`), `onCheckedChange` (`Switch`, `Checkbox`) and `onOpenChange` (`Sheet`, `Dialog`, `Modal`, `ContextMenu`, `SidebarProvider`). Each receives the new value, not an event.
- **Controlled is `value` + `onValueChange`; uncontrolled is `defaultValue`.** Same for `checked`/`defaultChecked` and `open`/`defaultOpen`. Don't pass `value` without the handler.
- **`Progress` runs from 0 to `max`, and `max` defaults to 1.** `value={0.4}` is 40%. For a percentage, pass `max={100}`. Leave `value` out for indeterminate.
- **Use router links through the component's own hook.** `TabBar`: items with `href` plus `link={Link}`. `SidebarMenuButton`: `render={<Link href="…" />}`. `Toolbar` items: `href`.

### Composition → [composition.md](./rules/composition.md)

- **`Button` has `loading`.** It swaps the icon for a `Spinner` and takes no presses. Don't hand-roll a spinner in a button.
- **`Button` has `destructive`.** Don't tint it red yourself.
- **Primary action: `variant="filled"`.** Everything else stays `glass`.
- **Overlays handle their own stacking.** `Dialog`, `Sheet` and `Modal` open as a native modal `<dialog>` in the top layer; `ContextMenu` and `Combobox` lists are portaled over the page. Never give them a `z-index` or portal them yourself.
- **`Menu` opens in place, growing out of its trigger.** Don't put it inside an ancestor with `overflow: hidden`, or the menu is clipped.
- **One question → `Dialog`. A form or panel → `Modal`. From the bottom edge, draggable → `Sheet`.**
- **`Modal`'s `size` sizes the controls in it.** Set `size="sm"` on the `Modal`, not on each `Button`/`Input`/`Select`/`Stepper`/`SegmentedControl`/`Combobox`.
- **`Sidebar` parts nest in order:** `SidebarProvider` → `Sidebar` (+ `SidebarInset` beside it) → `SidebarHeader`/`SidebarContent`/`SidebarFooter` → `SidebarGroup` → `SidebarGroupContent` → `SidebarMenu` → `SidebarMenuItem` → `SidebarMenuButton`.
- **Content that scrolls under a bar goes in `ScrollArea` with `bar={depth}`.** Don't hand-roll a blur/fade mask.

### Styling → [styling.md](./rules/styling.md)

- **Don't size icons inside components.** Pass an SVG with `stroke="currentColor"`/`fill="currentColor"` through `icon`; Glisse sizes and colours it.
- **Don't override heights.** Controls are 28 / 32 / 40 px through `size="sm" | "md" | "lg"`.
- **Tint with `tint`, accent with `--lg-fill`.** No raw `background` on glass.
- **Dark mode follows the system.** Force it with `data-theme="light"` or `data-theme="dark"` on any ancestor. No `dark:` overrides.

### Accessibility → [accessibility.md](./rules/accessibility.md)

- **Every control without visible text needs an `aria-label`:** `Switch`, `Slider`, `Stepper`, `Input`/`SearchField` without a `<label>`, icon-only `Button`, `SegmentedControl`, `RadioGroup`, `Progress`. `Menu` and `ContextMenu` require it.
- **`Sheet` needs a `title` or an `aria-label`. `Dialog` and `Modal` need a `title`** (or `Modal.Title`).
- **Glisse handles reduced transparency, increased contrast and reduced motion itself.** Don't add your own media queries for them.

## Key Patterns

```tsx
// Glass over a marked backdrop, shaped by its radius.
<div style={{ position: "relative" }}>
  <img data-glisse-backdrop="" src="/photo.jpg" alt="" />
  <Glass style={{ position: "absolute", inset: "auto 16px 16px", borderRadius: 24, padding: 16 }}>Caption</Glass>
</div>

// Controlled state: onValueChange / onCheckedChange get the value, not an event.
<Slider aria-label="Volume" value={volume} onValueChange={setVolume} />
<Switch aria-label="Wi-Fi" checked={wifi} onCheckedChange={setWifi} />

// Items arrays, not child components.
<SegmentedControl
  aria-label="Range"
  items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]}
  defaultValue="week"
/>

// Primary, destructive and busy buttons.
<Button variant="filled" loading={saving}>Save</Button>
<Button destructive>Delete</Button>
<Button icon={<PlusIcon />} aria-label="Add" />

// A question, with its buttons.
<Dialog
  open={open}
  onOpenChange={setOpen}
  title="Delete “Notes”?"
  description="You can’t undo this action."
  actions={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button destructive onClick={remove}>Delete</Button></>}
/>
```

## Component Selection

| Need | Use |
| --- | --- |
| A glass surface, card or lens | `Glass` (`variant`, `interactive`, `tint`) |
| An action | `Button` (`variant="filled"` for the primary one) |
| On/off | `Switch` (iOS-style), `Checkbox` (macOS-style, in a list of options) |
| One of 2–5 options, side by side | `SegmentedControl` |
| One of a few, in a list | `RadioGroup` |
| One of many, compact | `Select` (native list), `Combobox` (type to filter) |
| A number | `Slider` (continuous), `Stepper` (counts) |
| Text | `Input` (`icon`, `trailing`, `clearable`), `SearchField` |
| App navigation, bottom | `TabBar` |
| App navigation, side | `Sidebar` and its parts |
| Window bar with buttons and a title | `Toolbar` + `ToolbarTitle` |
| Actions behind a "…" button | `Menu` |
| Actions on right-click | `ContextMenu` |
| Confirm or alert | `Dialog` (`dismissible={false}` for an alert) |
| A form or panel over the page | `Modal` with `Modal.Header`/`Body`/`Footer` |
| A panel from the bottom edge | `Sheet` (`snapPoints`, `title`, `closeButton`, `action`) |
| Content scrolling under a bar | `ScrollArea` (`bar`, `foot`) |
| Progress, known or not | `Progress` (bar), `Spinner` (indeterminate) |

## Converting an existing UI

Asked to turn an interface that already exists into Liquid Glass ("make my app liquid glass", "convert this page to Glisse"):

1. Install `glisse`, and read the components the project has: its own, and any kit's (shadcn/ui, Radix, MUI, Headless UI).
2. Replace each control with its Glisse counterpart from **Component Selection** above. Keep its state, handlers, labels and `aria-*`; rename the handlers (`onChange` → `onValueChange` / `onCheckedChange`, `onOpenChange` stays) and move option lists into `items`.
3. Give glass something to be over: a picture, video or the page's own content behind bars, sheets and cards, marked with `data-glisse-backdrop`. Over a flat page, glass is only an outline.
4. Remove what Glisse now does: the old components' classes and variants, hand-rolled blur and `backdrop-filter`, spinners in buttons, `z-index` on overlays, `dark:` overrides.
5. Leave layout, routing, data and copy as they are. Convert a page at a time when the app is large, and say what was left unconverted and why.

| From | To |
| --- | --- |
| Button, IconButton | `Button` (`variant="filled"` for the primary one; `icon`; `destructive`; `loading`) |
| Input, Textarea-less text fields, search boxes | `Input`, `SearchField` |
| Select, Dropdown (choose one) | `Select`, or `Combobox` when it filters as you type |
| Switch, Toggle | `Switch`; Checkbox → `Checkbox`; RadioGroup → `RadioGroup` |
| Tabs, ToggleGroup | `SegmentedControl`; bottom navigation → `TabBar` |
| DropdownMenu | `Menu`; right-click menus → `ContextMenu` |
| AlertDialog | `Dialog`; Dialog with a form → `Modal`; Drawer / bottom Sheet → `Sheet` |
| Sidebar, side navigation | `Sidebar` and its parts, inside `SidebarProvider` |
| Header bars, action bars | `Toolbar` + `ToolbarTitle`; what scrolls under them → `ScrollArea` |
| Slider, number steppers, progress bars, spinners | `Slider`, `Stepper`, `Progress`, `Spinner` |
| Card, Popover surface, panel | `Glass` |

There is no Glisse `Textarea`, `Table`, `Tooltip`, `Popover`, `Accordion` or date picker: keep the project's own, and put it on `Glass` where it should be glass.

## Reference

- [components.md](./components.md): every component's props, item types and parts.
- [theming.md](./theming.md): custom properties, dark mode, accessibility preferences.
- Rules: [glass.md](./rules/glass.md), [composition.md](./rules/composition.md), [styling.md](./rules/styling.md), [accessibility.md](./rules/accessibility.md).
