# Accessibility

## Contents

- Name every control that has no visible text
- Label checkboxes and switches with a label element
- Name overlays
- Leave the accessibility preferences to Glisse
- Glass over text and pictures must stay readable

---

## Name every control that has no visible text

Controls render their own native elements (`button`, `input`, `select`, `dialog`), so a screen reader reads them correctly once they have a name. A control without visible text needs an `aria-label`:

- `Switch`, `Slider`, `Stepper`, `Progress`, `Spinner` (it defaults to "Loading")
- `Input`, `SearchField`, `Combobox` and `Select` without a `<label>`
- `SegmentedControl` and `RadioGroup` (the group's name)
- A `Button` with only an `icon`
- `Menu` and `ContextMenu`: `aria-label` is required by their types

**Incorrect:**

```tsx
<Switch defaultChecked />
<Slider defaultValue={40} />
<Button icon={<TrashIcon />} />
<SearchField placeholder="Search" />
```

**Correct:**

```tsx
<Switch aria-label="Wi-Fi" defaultChecked />
<Slider aria-label="Volume" defaultValue={40} />
<Button icon={<TrashIcon />} aria-label="Delete" />
<SearchField aria-label="Search" placeholder="Search" />
```

`Toolbar` button items need no `aria-label`: an item with an `icon` uses its `label` as its name and tooltip.

---

## Label checkboxes and switches with a label element

When a checkbox or switch has visible text beside it, wrap both in a `<label>` so the text names the control and a click on it toggles it.

**Incorrect:**

```tsx
<div>
  <Checkbox defaultChecked />
  <span>Show hidden files</span>
</div>
```

**Correct:**

```tsx
<label>
  <Checkbox defaultChecked /> Show hidden files
</label>

<label style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
  Allow comments <Switch defaultChecked />
</label>
```

`RadioGroup` labels its own items from their `label`.

---

## Name overlays

- `Dialog`: `title` names it. Always give one.
- `Modal`: `title`, or a `Modal.Title` in `Modal.Header`.
- `Sheet`: `title` (shown in its top bar), or an `aria-label` when it has no title bar.

**Incorrect:**

```tsx
<Sheet open={open} onOpenChange={setOpen}>…</Sheet>
```

**Correct:**

```tsx
<Sheet aria-label="Places" open={open} onOpenChange={setOpen}>…</Sheet>
<Sheet title="Share album" open={open} onOpenChange={setOpen}>…</Sheet>
```

---

## Leave the accessibility preferences to Glisse

Glass turns opaque under `prefers-reduced-transparency` and `prefers-contrast: more`, and its springs settle at once under `prefers-reduced-motion`. Don't add your own media queries to switch the glass off or stop its animations.

---

## Glass over text and pictures must stay readable

What's on glass is read against whatever is behind it. Keep text on `clear` glass short and bold, use the default or `regular` glass for body text, and test controls over the actual backdrop they'll sit on. A busy or very light backdrop behind white labels can fall below a 3:1 contrast ratio.
