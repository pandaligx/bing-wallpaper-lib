# Composition & State

## Contents

- There is no onChange
- Controlled and uncontrolled
- Items arrays, not child components
- Router links
- Buttons: filled, destructive, loading, icon
- Choosing an overlay
- Dialog takes title, description and actions
- Modal: parts or props, and its size
- Sheet: snap points and its top bar
- Menu opens in place
- Toolbar items and groups
- Sidebar nests in a fixed order
- Content under a bar goes in ScrollArea
- Progress runs from 0 to 1

---

## There is no onChange

Glisse's controls leave out the DOM `onChange` and call a handler with the new value instead.

| Handler | Components |
| --- | --- |
| `onValueChange(value)` | `Slider`, `Stepper` (number); `Input`, `SearchField`, `SegmentedControl`, `TabBar`, `Select`, `RadioGroup`, `Sidebar` (string); `Combobox` (string or `null`) |
| `onCheckedChange(checked)` | `Switch`, `Checkbox` |
| `onOpenChange(open)` | `Sheet`, `Dialog`, `Modal`, `ContextMenu`, `SidebarProvider` |
| `onInputValueChange(text)` | `Combobox` (what's typed) |

**Incorrect:**

```tsx
<Input value={name} onChange={(e) => setName(e.target.value)} />
<Switch checked={on} onChange={(e) => setOn(e.target.checked)} />
<Slider value={v} onChange={(e) => setV(Number(e.target.value))} />
```

**Correct:**

```tsx
<Input aria-label="Name" value={name} onValueChange={setName} />
<Switch aria-label="Wi-Fi" checked={on} onCheckedChange={setOn} />
<Slider aria-label="Volume" value={v} onValueChange={setV} />
```

---

## Controlled and uncontrolled

Pass `value` with its handler to control a component, or `defaultValue` alone to let it keep its own state. The same pairs are `checked`/`defaultChecked`/`onCheckedChange` and `open`/`defaultOpen`/`onOpenChange`.

**Incorrect:**

```tsx
// Controlled with no handler: the user can't change it.
<SegmentedControl items={items} value="week" />
```

**Correct:**

```tsx
<SegmentedControl aria-label="Range" items={items} defaultValue="week" />
<SegmentedControl aria-label="Range" items={items} value={range} onValueChange={setRange} />
```

---

## Items arrays, not child components

Most components take their options as data.

| Component | `items` |
| --- | --- |
| `SegmentedControl` | `{ value, label }[]` |
| `TabBar` | `{ value, label, icon?, href? }[]` |
| `Select`, `RadioGroup` | `{ value, label, disabled? }[]` |
| `Combobox` | `{ value, label?, disabled? }[]` |
| `Menu`, `ContextMenu` | `({ label, icon?, onSelect?, destructive?, disabled? } \| "separator")[]` |
| `Toolbar` | groups of `{ label, icon?, onSelect?, href?, target?, disabled?, pressed? }[]`, `"spacer"`, or any element |

**Incorrect:**

```tsx
<Menu aria-label="More">
  <MenuItem onSelect={rename}>Rename</MenuItem>
  <MenuItem onSelect={remove}>Delete</MenuItem>
</Menu>

<div className="tabs">
  {tabs.map((t) => (
    <Button key={t.value} variant={t.value === tab ? "filled" : "glass"} onClick={() => setTab(t.value)}>{t.label}</Button>
  ))}
</div>
```

**Correct:**

```tsx
<Menu
  aria-label="More"
  items={[
    { label: "Rename", onSelect: rename },
    "separator",
    { label: "Delete", onSelect: remove, destructive: true },
  ]}
/>

<SegmentedControl aria-label="View" items={tabs} value={tab} onValueChange={setTab} />
```

---

## Router links

Each component that navigates has its own way to take a router's link component.

**Incorrect:**

```tsx
<TabBar items={tabs} onValueChange={(value) => router.push(`/${value}`)} />

<SidebarMenuButton onClick={() => router.push("/inbox")}>Inbox</SidebarMenuButton>
```

**Correct:**

```tsx
import Link from "next/link";

// TabBar: give tabs an href, and the bar your Link.
<TabBar
  items={[
    { value: "home", label: "Home", icon: <HomeIcon />, href: "/" },
    { value: "search", label: "Search", icon: <SearchIcon />, href: "/search" },
  ]}
  value={current}
  link={Link}
/>

// Sidebar: render the row as your Link.
<SidebarMenuButton value="inbox" render={<Link href="/inbox" />}>
  <TrayIcon />
  <span>Inbox</span>
</SidebarMenuButton>

// Toolbar: items with an href are links.
<Toolbar aria-label="Docs" items={[[{ label: "GitHub", icon: <GitHubIcon />, href: "https://github.com/…", target: "_blank" }]]} />
```

---

## Buttons: filled, destructive, loading, icon

- `variant="filled"` is for the one primary action in a view. Everything else is the default `glass`.
- `destructive` marks an action that deletes or can't be undone (red glass, with a white label).
- `loading` swaps the icon for a `Spinner`, keeps the button's look and focus, and ignores presses.
- `icon` with no children makes a circular icon button. Give it an `aria-label`.

**Incorrect:**

```tsx
<Button style={{ background: "red", color: "white" }}>Delete</Button>

<Button disabled={saving}>
  {saving ? <Spinner /> : null} Save
</Button>

<Button><PlusIcon /></Button>
```

**Correct:**

```tsx
<Button destructive>Delete</Button>

<Button variant="filled" loading={saving}>Save</Button>

<Button icon={<PlusIcon />} aria-label="Add" />
<Button icon={<PlusIcon />}>New note</Button>
```

---

## Choosing an overlay

| Need | Use |
| --- | --- |
| Ask or say one thing; the page waits for the answer | `Dialog` (`dismissible={false}` for an alert that needs an answer) |
| A form, settings or a panel in the middle of the window | `Modal` |
| A panel from the bottom edge, draggable between heights or down to close | `Sheet` |
| Actions behind a button | `Menu` |
| Actions on right-click | `ContextMenu` |

`Dialog`, `Sheet` and `Modal` open as a native modal `<dialog>` in the top layer, and `ContextMenu` and `Combobox` lists are portaled over the page. Don't give any of them a `z-index`, and don't wrap them in a portal.

---

## Dialog takes title, description and actions

`Dialog` is built from props. `actions` are the buttons along its bottom edge, the one to press last at the end.

**Incorrect:**

```tsx
<Dialog open={open} onOpenChange={setOpen}>
  <h2>Delete “Notes”?</h2>
  <p>You can’t undo this action.</p>
  <div className="buttons">…</div>
</Dialog>
```

**Correct:**

```tsx
<Dialog
  open={open}
  onOpenChange={setOpen}
  title="Delete “Notes”?"
  description="This item will be deleted immediately. You can’t undo this action."
  actions={
    <>
      <Button onClick={() => setOpen(false)}>Cancel</Button>
      <Button destructive onClick={remove}>Delete</Button>
    </>
  }
/>
```

---

## Modal: parts or props, and its size

Compose a `Modal` from `Modal.Header` (with `Modal.Title`, `Modal.Action` and `Modal.Close`), `Modal.Body` and `Modal.Footer`, or make the same parts with the `title`, `closeButton`, `action` and `footer` props. `Modal.Body` scrolls under the header when the content is taller than the window. The parts are also exported by name (`ModalHeader`, `ModalTitle`, `ModalAction`, `ModalClose`, `ModalBody`, `ModalFooter`).

`Modal.Close` with no children is the close cross; with a label it's a `Button` that closes the modal.

`size` on the `Modal` sets the height of every `Button`, `Input`, `Select`, `Stepper`, `SegmentedControl` and `Combobox` inside that doesn't set its own. Use `size="sm"` for a compact Mac-style panel.

**Incorrect:**

```tsx
<Modal open={open} onOpenChange={setOpen}>
  <div className="modal-header">New project <button onClick={() => setOpen(false)}>×</button></div>
  <Input size="sm" aria-label="Name" />
  <Select size="sm" aria-label="Template" items={templates} />
  <Button size="sm" onClick={() => setOpen(false)}>Cancel</Button>
  <Button size="sm" variant="filled">Create</Button>
</Modal>
```

**Correct:**

```tsx
<Modal open={open} onOpenChange={setOpen} size="sm">
  <Modal.Header>
    <Modal.Title>New project</Modal.Title>
    <Modal.Close />
  </Modal.Header>
  <Modal.Body>
    <Input aria-label="Name" placeholder="Name" />
    <Select aria-label="Template" items={templates} />
  </Modal.Body>
  <Modal.Footer>
    <Modal.Close>Cancel</Modal.Close>
    <Button variant="filled" onClick={create}>Create</Button>
  </Modal.Footer>
</Modal>
```

---

## Sheet: snap points and its top bar

- `snapPoints` are the heights it rests at, least first: fractions of the window (`0.5`) or pixel lengths (`"320px"`). Without them it's as tall as its content.
- `fadeFromIndex` is the snap point from which the page behind dims.
- `title`, `closeButton` and `action` put a bar across its top. `handle` (on by default) is the grabber.
- `fullWidth` spans the bottom edge instead of floating in from the sides.

```tsx
<Sheet
  open={open}
  onOpenChange={setOpen}
  title="Share album"
  closeButton
  action={<Button variant="filled" onClick={() => setOpen(false)}>Done</Button>}
  snapPoints={[0.4, 0.9]}
>
  …
</Sheet>
```

---

## Menu opens in place

`Menu` is its own trigger (an ellipsis button, or `icon`) and grows out of it, as on iOS. It's positioned on the trigger rather than portaled, so an ancestor with `overflow: hidden` clips it. `align` sets which edge of the trigger it lines up with (`"end"` by default).

**Incorrect:**

```tsx
<div style={{ overflow: "hidden", borderRadius: 16 }}>
  <Menu aria-label="More" items={items} />
</div>
```

**Correct:**

```tsx
<div style={{ borderRadius: 16 }}>
  <Menu aria-label="More" items={items} />
</div>
```

---

## Toolbar items and groups

In `items`, an array of button items is a group on one piece of glass; `"spacer"` pushes what follows to the far end; anything else (a `ToolbarTitle`, `SearchField`, `SegmentedControl`) sits in the bar at the buttons' height. A button with an icon shows the icon and uses its `label` as its accessible name and tooltip. `pressed` marks a toggled-on button.

```tsx
<Toolbar
  aria-label="Library"
  items={[
    [{ label: "Back", icon: <ChevronLeft /> }, { label: "Forward", icon: <ChevronRight />, disabled: true }],
    <ToolbarTitle title="Library" subtitle="24 albums" />,
    "spacer",
    [
      { label: "Grid", icon: <GridIcon />, pressed: view === "grid", onSelect: () => setView("grid") },
      { label: "List", icon: <ListIcon />, pressed: view === "list", onSelect: () => setView("list") },
    ],
    <SearchField aria-label="Search" placeholder="Search" />,
  ]}
/>
```

---

## Sidebar nests in a fixed order

`SidebarProvider` → `Sidebar` (with `SidebarInset` beside it for the page) → `SidebarHeader` / `SidebarContent` / `SidebarFooter` → `SidebarGroup` → `SidebarGroupLabel` + `SidebarGroupContent` → `SidebarMenu` → `SidebarMenuItem` → `SidebarMenuButton`. Rows under a row go in `SidebarMenuSub` → `SidebarMenuSubItem` → `SidebarMenuSubButton`.

The selected row is the `Sidebar`'s `value`, matched against each `SidebarMenuButton`'s `value` (or mark it yourself with `isActive`). `SidebarTrigger` shows and hides it; ⌘B / Ctrl+B does too. `useSidebar()` gives `state`, `open`, `setOpen` and `toggleSidebar`.

**Incorrect:**

```tsx
<Sidebar>
  <SidebarMenuButton>Inbox</SidebarMenuButton>
</Sidebar>
<main>…</main>
```

**Correct:**

```tsx
<SidebarProvider>
  <Sidebar aria-label="Mail" defaultValue="inbox">
    <SidebarHeader>
      <SidebarTrigger />
    </SidebarHeader>
    <SidebarContent>
      <SidebarGroup>
        <SidebarGroupLabel>Mailboxes</SidebarGroupLabel>
        <SidebarGroupContent>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton value="inbox">
                <TrayIcon />
                <span>Inbox</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroupContent>
      </SidebarGroup>
    </SidebarContent>
  </Sidebar>
  <SidebarInset>…</SidebarInset>
</SidebarProvider>
```

With `collapsible="icon"` the sidebar closes to a rail of icons; give each `SidebarMenuButton` a `tooltip` so it's named there.

---

## Content under a bar goes in ScrollArea

Lay the bar over the area's top and give its depth as `bar`; what scrolls behind the bar blurs and fades, as under a macOS toolbar. `foot` does the same at the bottom.

**Incorrect:**

```tsx
<div style={{ height: 400, overflow: "auto" }}>
  <Toolbar style={{ position: "sticky", top: 0, backdropFilter: "blur(20px)" }} items={items} />
  …
</div>
```

**Correct:**

```tsx
<div style={{ position: "relative", display: "flex", flexDirection: "column", height: 400 }}>
  <Toolbar style={{ position: "absolute", inset: "0 0 auto", zIndex: 1 }} items={items} />
  <ScrollArea bar={52}>…</ScrollArea>
</div>
```

In a sidebar, wrap `SidebarContent` in the `ScrollArea`; the header and footer are laid over it for you:

```tsx
<Sidebar>
  <SidebarHeader>…</SidebarHeader>
  <ScrollArea bar={102} foot={56}>
    <SidebarContent>…</SidebarContent>
  </ScrollArea>
  <SidebarFooter>…</SidebarFooter>
</Sidebar>
```

---

## Progress runs from 0 to 1

`Progress`'s `max` defaults to `1`. Leave `value` out for an indeterminate bar. For an indeterminate wait without a bar, use `Spinner`.

**Incorrect:**

```tsx
<Progress aria-label="Uploading" value={40} />
```

**Correct:**

```tsx
<Progress aria-label="Uploading" value={0.4} />
<Progress aria-label="Uploading" value={40} max={100} />
<Progress aria-label="Preparing" />
```
