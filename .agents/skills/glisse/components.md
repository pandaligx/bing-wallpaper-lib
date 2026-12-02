# Components

Every component is imported from `"glisse"` and forwards a `ref`. Unless noted, other props (`className`, `style`, `id`, `data-*`, `aria-*`, DOM events) pass through to the component's element. Live examples: `https://glisse.kelvinzhang.ca/docs/components/<slug>`.

Shared conventions:

- **Value:** `value` (controlled) / `defaultValue` (uncontrolled) / `onValueChange(value)`.
- **Checked:** `checked` / `defaultChecked` / `onCheckedChange(checked)`.
- **Open:** `open` / `defaultOpen` / `onOpenChange(open)`.
- **Size:** `size?: "sm" | "md" | "lg"` is 28 / 32 / 40 px; with none, the control's own, or the `size` of the `Modal` it's in.

## Contents

Surfaces: [Glass](#glass) · Actions: [Button](#button), [Menu](#menu), [ContextMenu](#contextmenu) · Choices: [Switch](#switch), [Checkbox](#checkbox), [SegmentedControl](#segmentedcontrol), [RadioGroup](#radiogroup), [Select](#select), [Combobox](#combobox) · Numbers: [Slider](#slider), [Stepper](#stepper) · Text: [Input](#input), [SearchField](#searchfield) · Navigation: [TabBar](#tabbar), [Sidebar](#sidebar), [Toolbar](#toolbar), [ScrollArea](#scrollarea) · Overlays: [Dialog](#dialog), [Modal](#modal), [Sheet](#sheet) · Status: [Progress](#progress), [Spinner](#spinner)

---

## Glass

The material itself. Every other component is built on it. Slug: `glass`. Element: `div`.

```tsx
<Glass style={{ borderRadius: 24, padding: 16 }}>…</Glass>
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `variant` | `"regular" \| "clear"` | | `regular` frosts; `clear` lets what's behind through, for over pictures and video. Left out, the glass every control is made of. |
| `interactive` | `boolean` | `false` | Answers a press: lit under the pointer, grown, flexed after a drag. |
| `tint` | `string` | | A colour that tints the glass. |

Its shape comes from its `border-radius`; a circle is a lens. Mark what's behind it with `data-glisse-backdrop` (see [rules/glass.md](./rules/glass.md)).

## Button

A button of glass, or filled with the accent colour for the primary action. Slug: `button`. Element: `button` (`type="button"` by default).

```tsx
<Button variant="filled">Continue</Button>
<Button icon={<PlusIcon />} aria-label="Add" />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `variant` | `"glass" \| "filled"` | `"glass"` | Clear glass, or filled with the accent colour. |
| `icon` | `ReactNode` | | Shown before the label. Alone, the button is a circle; give it an `aria-label`. |
| `destructive` | `boolean` | `false` | An action that deletes or can't be undone. |
| `tint` | `string` | | A glass button's label colour, or a filled button's fill. |
| `loading` | `boolean` | `false` | A `Spinner` takes the icon's place; it takes no presses. |
| `size` | `"sm" \| "md" \| "lg"` | | |

## Switch

A toggle whose thumb lifts into a lens of clear glass while it's held. Slug: `switch`. Element: `button`.

```tsx
<Switch aria-label="Wi-Fi" defaultChecked />
```

| Prop | Type | Default |
| --- | --- | --- |
| `checked` | `boolean` | |
| `defaultChecked` | `boolean` | `false` |
| `onCheckedChange` | `(checked: boolean) => void` | |

## Checkbox

A macOS checkbox; the browser's own input. Slug: `checkbox`. Element: `input`.

```tsx
<label><Checkbox defaultChecked /> Show hidden files</label>
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `checked` | `boolean` | | |
| `defaultChecked` | `boolean` | `false` | |
| `onCheckedChange` | `(checked: boolean) => void` | | |
| `indeterminate` | `boolean` | `false` | Some of what it stands for is on. |

## Slider

A value on a track; held, the thumb becomes a lens that magnifies the track. Slug: `slider`. Element: `input`.

```tsx
<Slider aria-label="Volume" defaultValue={40} />
```

| Prop | Type | Default |
| --- | --- | --- |
| `value` | `number` | |
| `defaultValue` | `number` | `min` |
| `onValueChange` | `(value: number) => void` | |
| `min` / `max` / `step` | `number` | `0` / `100` / `1` |

## Stepper

Two buttons on one piece of glass that step a number down or up. Slug: `stepper`. Element: `div`.

```tsx
<Stepper aria-label="Copies" defaultValue={1} min={1} max={10} />
```

| Prop | Type | Default |
| --- | --- | --- |
| `value` | `number` | |
| `defaultValue` | `number` | `0` |
| `onValueChange` | `(value: number) => void` | |
| `min` / `max` | `number` | |
| `step` | `number` | `1` |
| `size` | `"sm" \| "md" \| "lg"` | |
| `name` | `string` | Submits the value in a form. |
| `disabled` | `boolean` | |

## SegmentedControl

A choice between a few options, under a thumb that lifts into a lens. Slug: `segmented-control`. Element: `div`.

```tsx
<SegmentedControl aria-label="Range" items={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }]} defaultValue="week" />
```

| Prop | Type | |
| --- | --- | --- |
| `items` | `{ value: string; label: ReactNode }[]` | The segments, in order. |
| `value` / `defaultValue` | `string \| null` | |
| `onValueChange` | `(value: string) => void` | |
| `size` | `"sm" \| "md" \| "lg"` | |

## RadioGroup

One of a few, as macOS radio buttons; the browser's own inputs. Slug: `radio-group`. Element: `div`.

```tsx
<RadioGroup aria-label="Appearance" defaultValue="auto" items={[{ value: "auto", label: "Automatic" }, { value: "light", label: "Light" }]} />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `items` | `{ value: string; label: ReactNode; disabled?: boolean }[]` | | |
| `value` / `defaultValue` | `string \| null` | `null` | |
| `onValueChange` | `(value: string) => void` | | |
| `name` | `string` | | Submits the value in a form. |
| `orientation` | `"vertical" \| "horizontal"` | `"vertical"` | |
| `disabled` | `boolean` | | Turns every item off. |

## Select

A glass button that shows one choice and pops up the rest in the browser's own list. Slug: `select`. Element: `select`.

```tsx
<Select aria-label="Appearance" items={[{ value: "auto", label: "Automatic" }]} />
```

| Prop | Type | Default |
| --- | --- | --- |
| `items` | `{ value: string; label: string; disabled?: boolean }[]` | |
| `value` | `string` | |
| `defaultValue` | `string` | the first item |
| `onValueChange` | `(value: string) => void` | |
| `size` | `"sm" \| "md" \| "lg"` | |

## Combobox

A glass field that lists what matches as you type. Slug: `combobox`. Element: `input`.

```tsx
<Combobox aria-label="City" items={[{ value: "Lisbon" }, { value: "Paris" }]} onValueChange={setCity} />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `items` | `{ value: string; label?: string; disabled?: boolean }[]` | | `label` defaults to `value`. |
| `value` / `defaultValue` | `string \| null` | `null` | |
| `onValueChange` | `(value: string \| null) => void` | | `null` when the field is emptied. |
| `inputValue` | `string` | | What's typed, when controlled. |
| `onInputValueChange` | `(text: string) => void` | | For fetching matching items. |
| `filter` | `(item, text) => boolean` | label contains text, any case | |
| `empty` | `ReactNode` | `"No results"` | |
| `icon` | `ReactNode` | | Before the text. |
| `name` | `string` | | Submits the chosen value in a form. |
| `size` | `"sm" \| "md" \| "lg"` | | |

## Input

A text field on glass. Slug: `input`. Element: `input`.

```tsx
<Input aria-label="Name" placeholder="Name" />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `value` | `string` | | |
| `defaultValue` | `string` | `""` | |
| `onValueChange` | `(value: string) => void` | | |
| `icon` | `ReactNode` | | Before the text. |
| `trailing` | `ReactNode` | | After the text: a unit, a key (`<kbd>`), a button. |
| `clearable` | `boolean` | `false` | A button that clears it once it has text. |
| `size` | `"sm" \| "md" \| "lg"` | | |

## SearchField

An `Input` for searching: a magnifier, a placeholder and a clear button (on unless `clearable={false}`). Takes every `Input` prop but `type`. Slug: `search-field`.

```tsx
<SearchField aria-label="Search" />
<SearchField aria-label="Search" trailing={<kbd>/</kbd>} />  {/* the key shows until there's text */}
```

## TabBar

A row of tabs on glass whose selection lifts into a lens while held. Slug: `tab-bar`. Element: `div`.

```tsx
<TabBar items={[{ value: "home", label: "Home", icon: <HomeIcon /> }]} defaultValue="home" />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `items` | `{ value: string; label: ReactNode; icon?: ReactNode; href?: string }[]` | | An `href` makes the tab a link. |
| `value` / `defaultValue` | `string \| null` | | |
| `onValueChange` | `(value: string) => void` | | |
| `link` | `ElementType` | `"a"` | The component for tabs with an `href`, such as a router's `Link`. |

## Menu

A button that opens a menu of actions, growing out of the button as on iOS. Slug: `menu`. Element: `div` (no children).

```tsx
<Menu aria-label="More" items={[{ label: "Rename", onSelect: rename }, "separator", { label: "Delete", destructive: true, onSelect: remove }]} />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `items` | `(MenuItem \| "separator")[]` | | `MenuItem`: `{ label: ReactNode; icon?: ReactNode; onSelect?: () => void; destructive?: boolean; disabled?: boolean }`. |
| `aria-label` | `string` | | Required. Names the trigger and the menu. |
| `icon` | `ReactNode` | an ellipsis | The trigger's icon. |
| `align` | `"start" \| "end"` | `"end"` | The trigger edge the menu lines up with. |

It opens in place on its trigger, so keep it out of `overflow: hidden` ancestors.

## ContextMenu

A glass menu that opens where an area is right-clicked. Slug: `context-menu`. Element: `div` wrapping `children`.

```tsx
<ContextMenu aria-label="Photo" items={[{ label: "Rename" }]}>
  <img src="/photo.jpg" alt="" />
</ContextMenu>
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `items` | `(MenuItem \| "separator")[]` | | As `Menu`'s. |
| `aria-label` | `string` | | Required. |
| `disabled` | `boolean` | `false` | Leaves the browser's own menu. |
| `onOpenChange` | `(open: boolean) => void` | | |

## Toolbar

The bar across the top of a window, its buttons gathered into groups of glass. Slug: `toolbar`. Element: `div`.

```tsx
<Toolbar
  aria-label="Library"
  items={[
    [{ label: "Back", icon: <ChevronLeft /> }],
    <ToolbarTitle title="Library" subtitle="24 albums" />,
    "spacer",
    <SearchField aria-label="Search" />,
  ]}
/>
```

`items: ToolbarEntry[]`, in order:

- `ToolbarItem[]`: a group of buttons on one piece of glass. `ToolbarItem` is `{ label: string; icon?: ReactNode; onSelect?: () => void; href?: string; target?: string; disabled?: boolean; pressed?: boolean }`. With an icon, `label` is its accessible name and tooltip; with an `href`, it's a link (`pressed` doesn't apply).
- `"spacer"`: pushes what follows to the far end.
- Any other element: sits in the bar as it is, at the buttons' height (a `ToolbarTitle`, `SearchField`, `SegmentedControl`).

`ToolbarTitle` takes `title` (cut short before the buttons give way) and `subtitle`.

## ScrollArea

A view that scrolls under a bar: what passes behind the bar blurs and fades. Slug: `scroll-area`. Element: `div`.

| Prop | Type | |
| --- | --- | --- |
| `bar` | `number \| string` | How deep the bar over its top is, in px or a CSS length. |
| `foot` | `number \| string` | How deep what lies over its bottom is. |

Lay the bar over the area's top (`position: absolute`) and pass its depth as `bar`. Wrapped around `SidebarContent`, it lays the sidebar's header and footer over the list.

## Sidebar

A collapsible column of glass beside a window's content, put together from parts. Slug: `sidebar`.

Parts: `SidebarProvider` (holds the sidebar and the content beside it), `Sidebar` (the glass), `SidebarInset` (the content), `SidebarTrigger` (shows and hides it), `SidebarHeader`, `SidebarContent`, `SidebarFooter`, `SidebarGroup`, `SidebarGroupLabel`, `SidebarGroupAction`, `SidebarGroupContent`, `SidebarMenu`, `SidebarMenuItem`, `SidebarMenuButton`, `SidebarMenuBadge`, `SidebarMenuAction`, `SidebarMenuSub`, `SidebarMenuSubItem`, `SidebarMenuSubButton`, `SidebarSeparator`. Hook: `useSidebar()` → `{ state, open, setOpen, toggleSidebar }`.

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `SidebarProvider` `open` / `defaultOpen` / `onOpenChange` | | `defaultOpen: true` | |
| `SidebarProvider` `shortcut` | `string \| false` | `"b"` | With ⌘ or Ctrl, shows and hides it. |
| `SidebarProvider` `breakpoint` | `number` | `768` | Narrower than this, it lies over the content. |
| `Sidebar` `collapsible` | `"offcanvas" \| "icon" \| "none"` | `"offcanvas"` | Off the edge, down to a rail of icons, or not at all. |
| `Sidebar` `side` | `"start" \| "end"` | `"start"` | For `end`, put it after `SidebarInset`. |
| `Sidebar` `value` / `defaultValue` / `onValueChange` | `string \| null` | | The open row. |
| `SidebarMenuButton` `value` | `string` | | Matched against the `Sidebar`'s value; a press sets it. Also on `SidebarMenuSubButton`. |
| `SidebarMenuButton` `isActive` | `boolean` | | Marks the open row yourself, instead of `value`. |
| `SidebarMenuButton` `render` | `ReactElement` | | Draw the row as this element: `<a href="…" />` or a router `Link`. |
| `SidebarMenuButton` `size` | `"sm" \| "default" \| "lg"` | `"default"` | `lg` is a taller row that holds anything. |
| `SidebarMenuButton` `tooltip` | `ReactNode` | | Its label once the sidebar is down to icons. |
| `SidebarGroup` / `SidebarMenuItem` `collapsible` | `boolean` | | Its label shows and hides its content; with `open` / `defaultOpen` / `onOpenChange`. |
| `SidebarMenuAction` `showOnHover` | `boolean` | | Shown only while the pointer or keyboard is on its row. |

Custom properties: `--lg-sidebar-width` (240px), `--lg-sidebar-width-icon` (50px), `--lg-sidebar-glass`, `--lg-sidebar-selection`.

## Dialog

A glass card that asks or says one thing and holds the page until it's answered. Slug: `dialog`. Element: `dialog`.

```tsx
<Dialog open={open} onOpenChange={setOpen} title="Delete “Notes”?" description="You can’t undo this action." actions={<>…</>} />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `open` / `defaultOpen` / `onOpenChange` | | `defaultOpen: false` | |
| `title` | `ReactNode` | | What it asks or says, in a line. Names the dialog. |
| `description` | `ReactNode` | | Under the title. |
| `actions` | `ReactNode` | | The buttons along its bottom edge, the one to press last at the end. |
| `dismissible` | `boolean` | `true` | Escape or a press outside closes it. When `false`, it's an alert dialog. |

## Modal

A glass panel in the middle of the window: a title bar, a footer, and content that scrolls between them. Slug: `modal`. Element: `dialog`.

```tsx
<Modal open={open} onOpenChange={setOpen}>
  <Modal.Header>
    <Modal.Title>New project</Modal.Title>
    <Modal.Close />
  </Modal.Header>
  <Modal.Body>…</Modal.Body>
  <Modal.Footer>
    <Modal.Close>Cancel</Modal.Close>
    <Button variant="filled">Create</Button>
  </Modal.Footer>
</Modal>

// The same, in props.
<Modal open={open} onOpenChange={setOpen} title="New project" footer={…}>…</Modal>
```

Parts (also exported as `ModalHeader`, `ModalTitle`, `ModalAction`, `ModalClose`, `ModalBody`, `ModalFooter`): `Modal.Header` is the bar, with `Modal.Title` and `Modal.Action` (far corner); `Modal.Close` is a close cross when empty, a `Button` with a label; `Modal.Body` scrolls under the header; `Modal.Footer` holds the buttons.

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `open` / `defaultOpen` / `onOpenChange` | | `defaultOpen: false` | |
| `title` | `ReactNode` | | In its top bar. Names it. |
| `closeButton` | `boolean` | `true` | A close button in its top corner, even when not dismissible. |
| `action` | `ReactNode` | | In the top's far corner, such as Done. |
| `footer` | `ReactNode` | | The buttons along its bottom. |
| `dismissible` | `boolean` | `true` | Escape or a press outside closes it. |
| `size` | `"sm" \| "md" \| "lg"` | | The height of every `Button`, `Input`, `Select`, `Stepper`, `SegmentedControl` and `Combobox` inside that sets none. |

## Sheet

A glass sheet that slides up from the bottom edge. Drag it between heights, or down to close it. Slug: `sheet`. Element: `dialog`.

```tsx
<Sheet aria-label="Share" open={open} onOpenChange={setOpen}>…</Sheet>
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `open` / `defaultOpen` / `onOpenChange` | | `defaultOpen: false` | |
| `snapPoints` | `(number \| string)[]` | | Heights it rests at, least first: a number is a fraction of the window, a string like `"320px"` a length. Without any, as tall as its content. |
| `activeSnapPoint` | `number \| string \| null` | | The snap point it rests at, when controlled. |
| `setActiveSnapPoint` | `(point) => void` | | Called with where a drag leaves it. |
| `fadeFromIndex` | `number` | the tallest | The snap point (index) from which the page dims. `0` dims at every height. |
| `dismissible` | `boolean` | `true` | A drag down, Escape or a press outside closes it. |
| `handle` | `boolean` | `true` | The grabber along its top. |
| `title` | `ReactNode` | | Centred in a bar along its top. Labels the sheet unless an `aria-label` does. |
| `closeButton` | `boolean` | `false` | A close button at its top's far corner, or near corner when there's an `action`. |
| `action` | `ReactNode` | | At its top's far corner, such as Done. |
| `fullWidth` | `boolean` | `false` | Spans the bottom edge instead of floating in from the sides. |

## Progress

A bar that fills as something gets done, as on macOS. Slug: `progress`. Element: `div`.

```tsx
<Progress aria-label="Uploading" value={0.4} />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `value` | `number` | | 0 to `max`. Left out, indeterminate. |
| `max` | `number` | `1` | |

## Spinner

Spokes that light in turn while something of unknown length goes on, as on macOS. Slug: `spinner`. Element: `span`.

```tsx
<Spinner aria-label="Loading messages" />
```

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | 16, 20 or 32 px wide. |
| `aria-label` | `string` | `"Loading"` | What it's waiting on. |

In a button, use `Button`'s `loading` instead.
