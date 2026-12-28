// Native NSH test input. Captures the gallery, both preview themes and grouped settings.
await app.setViewport(1100, 740);
await app.waitFor("latest-photo", {timeout: 30000});
await app.waitFor("toolbar-fps", {timeout: 30000});
await app.waitFor("hero-date", {timeout: 30000});
await app.waitUntil(() => {
  const reading = app.accessibility("toolbar-fps-value")?.name?.match(/^(\d+) FPS$/);
  return !!reading && app.texts().includes(reading[1]) && !app.texts().includes(reading[0]);
}, {timeout: 15000});
const settle = () => new Promise(resolve => setTimeout(resolve, 300));
// Read the date the featured photo actually opens. Both caption layers exist
// during a crossfade, and GTK may expose the text descendants as one label.
const heroDate = () => {
  const button = app.accessibility("latest-photo");
  return (button?.label || button?.name || "").match(/\d{4}-\d\d-\d\d/)?.[0];
};
for (const scheme of ["light", "dark"]) {
  await app.setColorScheme(scheme);
  await settle();
  await capture(scheme + "-library.png");
  await app.window("main").pressClose();
  try {
    await app.waitFor("exit-prompt");
  } catch (error) {
    await capture(scheme + "-close-timeout.png");
    throw error;
  }
  await settle();
  if (scheme === "dark") {
    const caption = heroDate();
    if (!caption) throw Error("Exit dialog background has no current slide");
    await new Promise(resolve => setTimeout(resolve, 4300));
    if (heroDate() !== caption) throw Error("Carousel moved behind the exit dialog");
  }
  await capture(scheme + "-exit.png");
  await app.press("cancel-exit");
  await app.waitFor("exit-prompt", {state: "gone"});
  await app.press("toolbar-language");
  await app.waitFor("English");
  await settle();
  await capture(scheme + "-languages.png");
  await app.keyboard.press("escape");
  const date = app.texts().find(value => /^\d{4}-\d\d-\d\d$/.test(value) && app.layout("photo-" + value));
  if (!date) throw Error("Visible dated tile missing");
  await app.hover("photo-" + date);
  await settle();
  await capture(scheme + "-tile-hover.png");
  await app.waitFor("hero-date", {timeout: 30000});
  await app.waitUntil(() => !!heroDate());
  const first = heroDate();
  await app.press("hero-next");
  try {
    await app.waitUntil(() => {
      const date = heroDate();
      return !!date && date !== first && !!app.layout("hero-download-" + date);
    }, {timeout: 15000});
  } catch (error) {
    await capture(scheme + "-hero-after-next.png");
    throw Error("Next photo: started " + first + ", preview now " + heroDate() +
      ", displayed caption " + app.accessibility("hero-date")?.name + ". " + error);
  }
  await app.press("hero-prev");
  await app.press("latest-photo");
  await app.waitFor("close-preview");
  await settle();
  await capture(scheme + "-viewer.png");
  if (platform === "windows") {
    // During preview the window deliberately gives the entire caption to
    // the photo. The real close button is exercised above and after return.
    let absent = false;
    try {
      await app.window("main").pressClose();
    } catch (error) {
      if (!String(error).includes("the window has no close button")) throw error;
      absent = true;
    }
    if (!absent || app.layout("exit-prompt")) throw Error("Caption buttons exposed over the viewer");
    await app.keyboard.press("escape");
    await app.waitFor("close-preview", {state: "gone"});
    await app.window("main").pressClose();
    await app.waitFor("cancel-exit");
    await app.press("cancel-exit");
    await app.waitFor("exit-prompt", {state: "gone"});
    await app.press("latest-photo");
    await app.waitFor("close-preview");
  } else {
    await app.window("main").pressClose();
    await app.waitFor("cancel-exit");
    await app.press("cancel-exit");
    await app.waitFor("exit-prompt", {state: "gone"});
  }
  await settle();
  await capture(scheme + "-viewer-restored.png");
  await app.hover("close-preview");
  await settle();
  await capture(scheme + "-close-hover.png");
  if (app.layout("preview-zoom")) throw Error("Removed zoom slider is still mounted");
  await app.press("close-preview");
  await app.waitFor("close-preview",{state:"gone"});
  await settle();
  await capture(scheme + "-viewer-closed.png");
  await app.scroll("wallpaper-grid", 1250);
  await app.waitFor("gallery-top");
  await settle();
  await capture(scheme + "-gallery-top.png");
  await app.press("gallery-top");
  await app.waitFor("gallery-top", {state: "gone"});
  await app.press("nav-settings");
  await app.waitFor("folder-path");
  await settle();
  await capture(scheme + "-preferences.png");
  if (platform === "linux") {
    await app.dragAndHold("show-fps-track", { x: -14 });
    await settle();
    await capture(scheme + "-switch-held.png");
    await app.drop();
  } else {
    await app.drag("show-fps-track", { x: -14 });
  }
  await app.waitFor("toolbar-fps", {state: "gone"});
  await app.waitUntil(() => app.accessibility("show-fps")?.checked === "false");
  await app.drag("show-fps-track", { x: 14 });
  await app.waitFor("toolbar-fps");
  if (platform === "linux") {
    await app.dragAndHold("role:adjustable[Font size]", { x: 12 });
    await app.waitFor("font-size-lens");
    await settle();
    await capture(scheme + "-slider-held.png");
    await app.drop();
    await app.waitFor("font-size-lens", {state: "gone"});
    await app.drag("role:adjustable[Font size]", { x: -12 });
  }
  await app.press("photo-motion");
  await app.waitFor("Disabled");
  await settle();
  await capture(scheme + "-settings-choice.png");
  await app.keyboard.press("escape");
  const folder = app.value("folder-path") || "";
  await app.clear("folder-path");
  await app.type("folder-path", "glass");
  await app.waitUntil(() => app.value("folder-path") === "glass");
  await capture(scheme + "-settings-input.png");
  await app.clear("folder-path");
  if (folder) await app.type("folder-path", folder);
  await app.setViewport(1800, 950);
  await settle();
  await capture(scheme + "-preferences-wide.png");
  await app.setViewport(620, 740);
  await settle();
  await capture(scheme + "-preferences-narrow.png");
  await app.setViewport(1100, 740);
  await app.press("nav-downloads");
  await app.waitFor("start-batch");
  await settle();
  await capture(scheme + "-downloads.png");
  await app.press("filter-Finished");
  await app.waitUntil(() => app.accessibility("filter-Finished")?.checked === "true");
  await settle();
  await capture(scheme + "-download-filter.png");
  await app.press("filter-All tasks");
  await app.press("range-picker");
  await settle();
  await capture(scheme + "-calendar.png");
  await app.keyboard.press("escape");
  for (const destination of ["favorites", "local"]) {
    await app.press("nav-" + destination);
    await app.waitFor("page-title");
    await settle();
    await capture(scheme + "-" + destination + ".png");
  }
  await app.press("nav-home");
  await app.waitFor("latest-photo");
  await app.setViewport(1800, 950);
  await settle();
  await capture(scheme + "-library-wide.png");
  await app.setViewport(1100, 740);
}
await app.press("nav-settings");
await app.scroll("settings-content", 1800);
await app.press("diagnostics");
await app.waitFor("close-diagnostics");
await app.press("close-diagnostics");
await app.press("nav-home");
await app.press("navigation");
await app.waitFor("sidebar",{state:"gone"});
await app.waitFor("nav-settings");
await capture("icon-rail.png");
