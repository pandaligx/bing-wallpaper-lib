import { expect, open, test } from "nsh/test";

test("restores the system language from both pickers and follows subsequent system changes", async () => {
  let language = "system";
  const settings = () => JSON.stringify({
    language, theme_preference: "system", wallpaper_target: { type: "all" },
    auto_wallpaper_hour: 8, auto_wallpaper_minute: 0, periodic_interval_minutes: 60,
  });
  const app = await open("./App.tsx", {
    platform: "windows", locale: "zh-CN", width: 1160, height: 780,
    modules: { "wallpaper-native": {
      "Library.preferences": settings, "Library.source": "",
      "Library.configure": (patch: string) => { language = JSON.parse(patch).language; return settings(); },
    } },
  });
  const home = (name: string) => app.waitUntil(() => app.accessibility("nav-home")?.name === name);
  await home("主页");
  await app.press("toolbar-language");
  await app.chooseMenuItem("English");
  await home("Home");
  await app.press("nav-settings");
  await app.press("language");
  await app.press("Follow system");
  await home("主页");
  expect(language).toBe("system");
  await app.press("language");
  await app.press("English");
  await home("Home");
  await app.setLocaleSettings({ languages: ["fr-FR"] });
  expect(app.accessibility("nav-home")?.name).toBe("Home");
  await app.press("toolbar-language");
  await app.chooseMenuItem("Follow system");
  await home("Accueil");
  expect(language).toBe("system");
  await app.setLocaleSettings({ languages: ["zh-CN"] });
  await home("主页");
});

test("opens a dated preview, archive month, favorites, downloads, local gallery and settings", async () => {
  const app = await open("./App.tsx", { width: 1100, height: 740 });
  await app.waitFor("latest-photo", { timeout: 30000 });
  await app.press("latest-photo");
  await app.waitFor("apply-photo");
  const preview = () => app.texts().find((line) => /^\d{4}-\d{2}-\d{2} ·/.test(line));
  const first = preview();
  expect(typeof first).toBe("string");
  await app.keyboard.press("right");
  await app.waitUntil(() => !!preview() && preview() !== first);
  await app.keyboard.press("left");
  await app.waitFor(first!);
  await app.keyboard.press("escape");
  await app.waitFor("apply-photo", { state: "gone" });
  await app.press("nav-favorites");
  await app.press("nav-downloads");
  await app.waitFor("batch-all");
  await app.press("nav-local");
  await app.waitFor("scan-local");
  await app.press("nav-settings");
  await app.waitFor("folder-path");
  await app.scroll("sidebar", 1500);
  await app.press("year-2018");
  await app.scroll("sidebar", 500);
  await app.press("month-2018-09");
  expect(app.texts()).toContain("2018-09");
  await app.press("nav-back");
  await app.waitFor("folder-path");
  await app.press("nav-forward");
  expect(app.texts()).toContain("2018-09");
  await app.press("nav-home");
  await app.waitFor("latest-photo", { timeout: 30000 });
});

test("centers the exit confirmation and restores the window on cancel", async () => {
  const app = await open("./App.tsx", {
    platform: "windows",
    width: 900,
    height: 660,
    modules: {
      "wallpaper-native": { "Library.trayAvailable": false, "Library.source": "" },
    },
  });
  await app.waitFor("latest-photo");
  await app.window("main").pressClose();
  await app.waitFor("cancel-exit");
  const box = app.layout("exit-prompt")!;
  expect(Math.abs(box.x + box.width / 2 - 450)).toBeLessThan(3);
  expect(Math.abs(box.y + box.height / 2 - 330)).toBeLessThan(3);
  await app.press("cancel-exit");
  await app.waitFor("cancel-exit", { state: "gone" });
  await app.waitFor("latest-photo");
});

test("copies the displayed diagnostic log and opens only the requested destination", async () => {
  const destinations: string[] = [];
  const report = "Bing Wallpaper Library 0.3.0 · windows x86_64\n2026-11-28 image decode failed";
  const app = await open("./App.tsx", {
    platform: "windows", width: 1100, height: 740,
    modules: {"wallpaper-native": {
      "Library.source": "", "Library.diagnosticReport": report,
      "Library.openLocation": (which: string) => { destinations.push(which); },
    }},
  });
  await app.waitFor("latest-photo");
  await app.press("nav-settings");
  await app.waitFor("folder-path");
  await app.scroll("settings-content", 2000);
  await app.press("diagnostics");
  await app.waitFor("close-diagnostics");
  expect(destinations).toEqual([]);
  await app.press("label:Copy log");
  expect(app.clipboardItem()?.text).toBe(report);
  await app.press("label:Open log");
  await app.press("label:Create issue");
  expect(destinations).toEqual(["log","issue"]);
  await app.press("close-diagnostics");
});
