import { expect, open, test } from "nsh/test";

test("keeps keyboard focus on the same archive year when a newer year arrives", async () => {
  let checks = 0;
  const catalogue = ["2027-01-01", "2026-12-31", "2018-09-11"].map(date => ({
    date, headline: date, description: "", thumbnail: "", preview: "",
  }));
  const app = await open("./App.tsx", {
    width: 1100, height: 740, platform: "windows", reducedMotion: true, clock: {},
    modules: { "wallpaper-native": {
      "Library.catalogRevision": () => ++checks,
      "Library.catalog": () => JSON.stringify(catalogue.slice(checks < 3 ? 1 : 0)),
      "Library.source": "GitHub", "Library.refresh": "", "Library.favorites": "[]",
      "Library.preferences": JSON.stringify({ auto_update_enabled: false, photo_motion: "off" }),
    } },
  });
  const expanded = () => app.accessibility("year-2018")?.expanded;
  await app.waitUntil(() => checks === 2);
  await app.waitFor("year-2018");
  await app.press("year-2018");
  expect(expanded()).toBe(true);
  await app.keyboard.press("left");
  expect(expanded()).toBe(false);
  await app.keyboard.press("right");
  expect(expanded()).toBe(true);
  await app.clock!.fastForward(30 * 60 * 1000 + 1);
  await app.waitFor("year-2027");
  expect(expanded()).toBe(true);
  await app.keyboard.press("left");
  expect(expanded()).toBe(false);
  await app.keyboard.press("right");
  expect(expanded()).toBe(true);
  await app.waitFor("month-2018-09");
});

test("hides FPS by default and keeps the search button beside the language picker", async () => {
  let show: boolean | undefined;
  const settings = () => JSON.stringify({
    language: "system", theme_preference: "system", show_fps: show,
    wallpaper_target: { type: "all" }, auto_wallpaper_hour: 8, auto_wallpaper_minute: 0, periodic_interval_minutes: 60,
  });
  const app = await open("./App.tsx", {
    platform: "windows", width: 860, height: 640,
    modules: { "wallpaper-native": {
      "Library.preferences": settings, "Library.source": "",
      "Library.configure": (patch: string) => { show = JSON.parse(patch).show_fps; return settings(); },
    } },
  });
  await app.waitFor("toolbar-search");
  expect(!!app.layout("toolbar-fps")).toBe(false);
  const buttons = ["nav-back", "nav-forward", "navigation", "toolbar-theme", "toolbar-language"].map(id => app.layout(id)!);
  const spacing = buttons[1].x - (buttons[0].x + buttons[0].width);
  for (let i = 1; i < buttons.length; i++) {
    const gap = buttons[i].x - (buttons[i - 1].x + buttons[i - 1].width);
    expect(Math.abs(gap - spacing)).toBeLessThan(1);
    expect(Math.abs(buttons[i].y - buttons[0].y)).toBeLessThan(1);
  }
  const language = app.layout("toolbar-language")!;
  expect(app.layout("toolbar-search")!.x >= language.x + language.width - 1).toBe(true);
  await app.press("nav-settings");
  expect(app.accessibility("show-fps")?.checked).toBe("false");
  await app.press("show-fps");
  await app.waitFor("toolbar-fps");
  const fps = app.layout("toolbar-fps")!;
  expect(fps.x >= language.x + language.width - 1).toBe(true);
  expect(app.layout("toolbar-search")!.x >= fps.x + fps.width - 1).toBe(true);
  const assertCentered = () => {
    const track = app.layout("show-fps-track")!, thumb = app.layout("show-fps-thumb")!;
    expect(Math.abs((thumb.y - track.y) - (track.y + track.height - thumb.y - thumb.height))).toBeLessThan(0.51);
    expect(Math.abs(thumb.height - 92 * 0.65 * 16 / 67)).toBeLessThan(0.6);
  };
  assertCentered();
  await app.press("show-fps");
  await app.waitFor("toolbar-fps", { state: "gone" });
  expect(show).toBe(false);
  assertCentered();
  await app.press("nav-home");
  await app.press("nav-settings");
  await app.press("show-fps");
  await app.waitFor("toolbar-fps");
  expect(show).toBe(true);
  await app.drag("show-fps-track", { x: -14 });
  await app.waitFor("toolbar-fps", { state: "gone" });
  expect(app.accessibility("show-fps")?.checked).toBe("false");
  await app.drag("show-fps-track", { x: 14 });
  await app.waitFor("toolbar-fps");
  expect(app.accessibility("show-fps")?.checked).toBe("true");
  await app.press("show-fps-track");
  await app.waitFor("toolbar-fps", { state: "gone" });
  expect(show).toBe(false);
});

test("lifts the font slider lens during a drag and saves its native value on release", async () => {
  let size = 12;
  const settings = () => JSON.stringify({ ui_font_size: size, language: "english", theme_preference: "system",
    wallpaper_target: { type: "all" }, auto_wallpaper_hour: 8, auto_wallpaper_minute: 0, periodic_interval_minutes: 60 });
  const app = await open("./App.tsx", { platform: "windows", width: 1100, height: 740, reducedMotion: true,
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.preferences": settings,
      "Library.configure": (patch: string) => { size = JSON.parse(patch).ui_font_size; return settings(); },
    } },
  });
  await app.press("nav-settings");
  await app.waitFor("font-size");
  await app.dragAndHold("role:adjustable[Font size]", { x: 48 });
  await app.waitFor("font-size-lens");
  const track = app.layout("font-size")!;
  const thumb = app.layout("font-size-lens")!;
  const nativeThumb = app.layout("role:adjustable[Font size]")!;
  expect(Math.abs(thumb.x - nativeThumb.x)).toBeLessThan(1);
  expect(Math.abs(thumb.width - nativeThumb.width)).toBeLessThan(1);
  const value = app.layout("font-size-value")!;
  // The expanded thumb reaches 20 px past either end of the track.
  expect(value.x - (track.x + track.width) >= 22).toBe(true);
  expect(nativeThumb.width).toBe(24);
  expect(nativeThumb.height).toBe(16);
  expect(size).toBe(12);
  await app.drop();
  await app.waitFor("font-size-lens", {state: "gone"});
  expect(size > 15 && size <= 20).toBe(true);
  // NSH reports the layout origin before it translates the native thumb by half its width.
  expect(Math.abs(nativeThumb.x - (track.x + track.width * (size - 10) / 10))).toBeLessThan(1);
});

test("defaults photo transitions to system and keeps an explicit choice", async () => {
  let motion: string | undefined;
  const settings = () => JSON.stringify({
    language: "system", theme_preference: "system", photo_motion: motion,
    wallpaper_target: { type: "all" }, auto_wallpaper_hour: 8, auto_wallpaper_minute: 0, periodic_interval_minutes: 60,
  });
  const app = await open("./App.tsx", {
    platform: "windows", locale: "en-US", reducedMotion: true, width: 1160, height: 780,
    modules: { "wallpaper-native": {
      "Library.preferences": settings, "Library.source": "",
      "Library.configure": (patch: string) => { motion = JSON.parse(patch).photo_motion; return settings(); },
    } },
  });
  await app.press("nav-settings");
  await app.waitFor("photo-motion");
  const systemLabels = () => app.texts().filter(text => text === "Follow system").length;
  const atDefault = systemLabels();
  await app.press("photo-motion");
  await app.press("Disabled");
  await app.waitUntil(() => motion === "off" && systemLabels() === atDefault - 1);
  await app.press("nav-home");
  await app.press("nav-settings");
  await app.waitFor("Disabled");
  await app.press("photo-motion");
  await app.press("Follow system");
  await app.waitUntil(() => motion === "system" && systemLabels() === atDefault);
});

test("honors reduced transparency in both themes and keeps the gallery and calendar usable", async () => {
  const app = await open("./App.tsx", {
    platform: "windows", width: 1000, height: 680,
    modules: { "wallpaper-native": {
      "Library.opaqueMaterials": true, "Library.source": "",
      "Library.preferences": JSON.stringify({ language: "en", theme_preference: "system",
        wallpaper_target: { type: "all" }, auto_wallpaper_hour: 8, auto_wallpaper_minute: 0, periodic_interval_minutes: 60 }),
      "Library.catalog": JSON.stringify([{ date: "2026-03-01", headline: "Beach", description: "", thumbnail: "", preview: "" }]),
    } },
  });
  await app.waitFor("latest-photo");
  for (const [scheme, color] of [["light", "#f5f5f7ff"], ["dark", "#222225ff"]] as const) {
    await app.setColorScheme(scheme);
    await app.waitUntil(() => app.viewStyle("window-surface")?.backgroundColor === color);
    for (const section of ["navigation-rail", "window-toolbar"]) {
      const fill = app.viewStyle(section)?.backgroundColor;
      expect(!fill || fill === "#00000000").toBe(true);
    }
    await app.press("latest-photo");
    await app.waitFor("close-preview");
    await app.keyboard.press("escape");
    await app.waitFor("close-preview", { state: "gone" });
    await app.press("nav-downloads");
    await app.press("range-picker");
    await app.waitFor("close-range");
    await app.keyboard.press("escape");
    await app.waitFor("close-range", { state: "gone" });
    await app.press("nav-home");
  }
});

// Stretch the complete title bar, including controls that ordinarily do not
// appear together during a fresh install. Do not reserve the caption area twice.
for (const [locale, size, scale, theme, reduced] of [
  ["zh-CN", 10, 1, "light", true], ["en-US", 12, 1.25, "dark", false],
  ["ja-JP", 14, 1.5, "light", false], ["ko-KR", 16, 1.75, "dark", true],
  ["fr-FR", 18, 2, "light", true], ["ru-RU", 20, 2, "dark", false],
] as const) {
  test("keeps search, FPS and restart separate at " + locale + " / " + size + " pt", async () => {
    const app = await open("./App.tsx", {
      platform: "windows", width: 1920, height: 1000, uiScale: scale,
      locale, colorScheme: theme, reducedMotion: reduced,
      modules: { "wallpaper-native": {
        "Library.source": "GitHub", "Library.refresh": "",
        "Library.preferences": JSON.stringify({
          language: "system", ui_font_size: size, theme_preference: "system", show_fps: true, auto_update_enabled: true,
        }),
        "Library.checkUpdate": (download: boolean) => JSON.stringify({
          state: download ? "staged" : "available", version: "0.3.7", provider: "GitHub",
        }),
      } },
    });
    await app.waitFor("toolbar-update");
    await app.waitUntil(() => (app.layout("toolbar-update")?.width ?? 0) > 32);
    await app.press("toolbar-search");
    await app.waitFor("search-input");
    for (const [w, h] of [[1920, 1000], [Math.round(870 * scale), Math.round(600 * scale)],
                          [Math.round(630 * scale), Math.round(386 * scale)]]) {
      await app.setViewport(w, h);
      const bar = app.layout("window-toolbar")!;
      const right = bar.x + bar.width;
      const buttons = ["toolbar-language", "toolbar-fps", "toolbar-search", "search-box", "toolbar-update"];
      const rects = buttons.map(id => app.layout(id)!);
      for (let i = 0; i < rects.length; i++) {
        const a = rects[i];
        if (!a || a.width <= 0 || a.height <= 0 || a.x < bar.x - 1 || a.x + a.width > right + 1)
          throw Error(buttons[i] + " outside title area " + JSON.stringify({ bar, rects }));
        for (const b of rects.slice(0, i)) {
          if (a.x + 1 < b.x + b.width && b.x + 1 < a.x + a.width &&
              a.y + 1 < b.y + b.height && b.y + 1 < a.y + a.height)
            throw Error("overlapping controls " + JSON.stringify({ bar, rects }));
        }
      }
    }
    await app.keyboard.press("escape");
    await app.waitFor("search-input", { state: "gone" });
  });
}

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
  await app.press("English");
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
  await app.press("Follow system");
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
  expect(app.accessibility("year-2018")?.expanded).toBe(true);
  await app.keyboard.press("left");
  await app.waitUntil(()=>app.accessibility("year-2018")?.expanded===false);
  await app.keyboard.press("right");
  await app.waitUntil(()=>app.accessibility("year-2018")?.expanded===true);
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

test("restores the Linux preview when a second dialog closes", async () => {
  const app = await open("./App.tsx", {
    platform: "linux", width: 900, height: 660,
    modules: { "wallpaper-native": {
      "Library.hostOs": "linux", "Library.trayAvailable": false, "Library.opaqueMaterials": false, "Library.source": "",
    } },
  });
  await app.waitFor("latest-photo");
  await app.window("main").pressClose();
  await app.waitFor("cancel-exit");
  await app.press("cancel-exit");
  await app.waitFor("exit-prompt", { state: "gone" });
  await app.press("latest-photo");
  await app.waitFor("close-preview");
  await app.window("main").pressClose();
  await app.waitFor("cancel-exit");
  await app.press("cancel-exit");
  await app.waitFor("exit-prompt", { state: "gone" });
  await app.waitFor("close-preview");
  await app.press("close-preview");
  await app.waitFor("close-preview", { state: "gone" });
  await app.window("main").pressClose();
  await app.waitFor("cancel-exit");
  await app.press("cancel-exit");
  await app.waitFor("exit-prompt", { state: "gone" });
  await app.press("nav-downloads");
  await app.waitFor("batch-all");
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
  const cancel = app.layout("cancel-exit")!, quit = app.layout("confirm-exit")!;
  expect(Math.abs(cancel.width - quit.width)).toBeLessThan(1);
  expect(cancel.y).toBe(quit.y);
  await app.press("cancel-exit");
  await app.waitFor("cancel-exit", { state: "gone" });
  await app.waitFor("latest-photo");
});

test("stacks the three resident window actions and cancels without quitting", async () => {
  const app = await open("./App.tsx", {
    platform: "windows", width: 640, height: 360,
    modules: { "wallpaper-native": { "Library.trayAvailable": true, "Library.source": "",
      "Library.preferences": JSON.stringify({ background_resident_enabled: false, language: "russian", ui_font_size: 20 }) } },
  });
  await app.waitFor("latest-photo");
  await app.window("main").pressClose();
  await app.waitFor("minimize-to-tray");
  const buttons = ["cancel-exit", "minimize-to-tray", "confirm-exit"].map(id => app.layout(id)!);
  for (let i = 1; i < buttons.length; i++) {
    expect(buttons[i].y >= buttons[i - 1].y + buttons[i - 1].height).toBe(true);
    expect(Math.abs(buttons[i].width - buttons[0].width)).toBeLessThan(1);
  }
  await app.press("cancel-exit");
  await app.waitFor("exit-prompt", { state: "gone" });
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

test("keeps offline diagnostics out of the gallery and retries from the current locale", async () => {
  const reason = "GitCode · https://api.gitcode.com/archive / https://cn.bing.com/HPImageArchive.aspx";
  const logs: string[] = [];
  let attempts = 0;
  const app = await open("./App.tsx", { platform:"windows", locale:"en-US", width:520, height:390,
    modules:{"wallpaper-native":{
      "Library.source":"GitCode",
      "Library.preferences":JSON.stringify({language:"system",auto_update_enabled:false}),
      "Library.refresh": () => {
        attempts++;
        if (attempts === 1) throw Error(reason);
        return attempts === 2 ? reason : "";
      },
      "Library.logError": (msg:string) => logs.push(msg),
    }},
  });
  await app.waitFor("retry-status");
  for (const [tag,label] of [
    ["zh-CN","部分壁纸来源暂时无法连接"], ["ja-JP","一部の壁紙の配信元に接続できません"],
    ["ko-KR","일부 배경화면 서버에 연결할 수 없습니다"], ["ru-RU","Некоторые источники обоев недоступны"],
    ["fr-FR","Certaines sources de fonds d’écran sont indisponibles"], ["en-US","Some wallpaper sources are unavailable"],
  ]) {
    await app.setLocaleSettings({languages:[tag]});
    await app.waitUntil(()=>app.texts("status").includes(label));
    expect(app.texts().join(" ").includes("https://")).toBe(false);
  }
  await app.press("retry-status");
  await app.waitUntil(()=>attempts===2 && logs.length===2);
  await app.waitFor("retry-status");
  expect(logs.every(entry=>entry.includes(reason))).toBe(true);
  await app.press("retry-status");
  await app.waitUntil(()=>attempts===3);
  await app.waitFor("status",{state:"gone"});
});

test("automatically stages an available update and waits for the user to restart", async () => {
  const requests: boolean[] = [];
  const app = await open("./App.tsx", {platform:"windows", modules:{"wallpaper-native":{
    "Library.source":"GitHub", "Library.refresh":"",
    "Library.preferences":JSON.stringify({language:"english",theme_preference:"system",auto_update_enabled:true}),
    "Library.checkUpdate": (download: boolean) => {
      requests.push(download);
      return JSON.stringify({state:download ? "staged" : "available",version:"0.3.2",provider:"GitHub"});
    },
  }}});
  await app.waitUntil(() => app.texts().includes("Restart to finish updating"));
  expect(requests).toEqual([false, true]);
  await app.press("toolbar-update");
  await app.press("label:Later");
  await app.waitFor("toolbar-update");
});

test("offers the localized restart caption only after verification", async () => {
  const requests: boolean[] = [];
  const app = await open("./App.tsx", {platform:"windows", width:1100, height:740, modules:{
    "wallpaper-native": { "Library.source":"GitHub", "Library.refresh":"", "Library.diagnosticReport":"Diagnostic report",
      "Library.preferences": JSON.stringify({language:"system",theme_preference:"system",auto_update_enabled:false,wallpaper_target:{type:"all"}}),
      "Library.checkUpdate": (download: boolean) => {
        requests.push(download);
        return JSON.stringify({state:download ? "staged" : "available",version:"0.3.1",provider:"GitHub"});
      },
    }
  }});
  await app.waitFor("latest-photo");
  await app.press("nav-settings");
  await app.scroll("settings-content", 10000);
  await app.press("check-update");
  await app.waitFor("toolbar-update");
  expect(app.accessibility("toolbar-update")?.name).toBe("Update available");
  expect(app.texts().includes("Restart to finish updating")).toBe(false);
  await app.press("toolbar-update");
  await app.press("label:Download");
  await app.press("label:Later");
  await app.waitUntil(() => app.accessibility("toolbar-update")?.name === "Restart to finish updating");
  expect(app.texts()).toContain("Restart to finish updating");
  expect(requests).toEqual([false,true]);
  await app.press("toolbar-update");
  await app.waitFor("label:Later");
  await app.press("label:Later");
  await app.waitFor("toolbar-update");
  for (const [tag, label] of [
    ["zh-CN", "请重启完成更新"], ["ja-JP", "再起動して更新を完了"],
    ["ko-KR", "다시 시작해 업데이트를 완료하세요"], ["ru-RU", "Перезапустите для завершения обновления"],
    ["fr-FR", "Redémarrez pour terminer la mise à jour"], ["en-US", "Restart to finish updating"],
  ]) {
    await app.setLocaleSettings({ languages: [tag] });
    await app.waitUntil(() => app.texts().includes(label));
    expect(app.accessibility("toolbar-update")?.name).toBe(label);
    await app.setViewport(435, 390);
    const button = app.layout("toolbar-update")!, language = app.layout("toolbar-language")!;
    expect(button.width > 30 && button.x >= 0 && button.x + button.width <= 435).toBe(true);
    expect(button.y >= language.y + language.height || button.x >= language.x + language.width).toBe(true);
    await app.setViewport(1100, 740);
  }
});

test("keeps gallery and navigation inside scaled Windows work areas including the taskbar", async () => {
  const app = await open("./App.tsx", {platform:"windows", locale:"fr-FR",width:1100,height:740, reducedMotion:true,
    modules: {"wallpaper-native": {"Library.source":""}}});
  await app.waitFor("latest-photo");
  for (const [px, py] of [[1366,768],[1920,1080],[2560,1440],[3440,1440],[3840,2160]]) {
    for (const factor of [1,1.25,1.5,1.75,2,2.25,2.5,3]) {
      // Windows reserves 48 logical points for the taskbar, plus room for the window frame.
      const w = Math.min(1160, Math.floor(px/factor) - 16);
      const h = Math.min(780, Math.floor(py/factor) - 64);
      await app.setViewport(w,h);
      const rail = app.layout("navigation-rail")!, grid = app.layout("wallpaper-grid")!;
      expect(grid.x >= rail.x + rail.width - 1 && grid.x + grid.width <= w + 1).toBe(true);
      for (const id of ["latest-photo", "hero-next", "toolbar-language", "nav-settings"]) {
        const box = app.layout(id)!;
        if (!box || box.x < -1 || box.y < -1 || box.width <= 0 || box.height <= 0 ||
            box.x + box.width > w + 1 || box.y + box.height > h + 1)
          throw Error(id + " exceeds " + w + "x" + h + " at " + factor + "x: " + JSON.stringify(box));
      }
    }
  }
});

test("keeps settings, downloads and preview controls reachable at high desktop scaling", async () => {
  const app = await open("./App.tsx", {platform:"windows",locale:"en-US",width:1100,height:740, reducedMotion:true,
    modules: {"wallpaper-native": {"Library.source":"GitHub", "Library.refresh":"", "Library.diagnosticReport":"Diagnostic report"}}});
  await app.waitFor("latest-photo");
  for (const factor of [1.5,1.75,2,2.25,2.5,3]) {
    const w = Math.min(1160, Math.floor(1920/factor) - 16);
    const h = Math.min(780, Math.floor(1080/factor) - 64);
    await app.setViewport(w,h);
    await app.press("latest-photo");
    await app.waitFor("close-preview");
    await app.press("close-preview");
    await app.waitFor("close-preview", { state: "gone" });
    await app.press("nav-downloads");
    await app.waitFor("range-picker");
    await app.press("batch-all");
    await app.press("range-picker");
    await app.keyboard.press("escape");
    await app.press("nav-settings");
    await app.scroll("settings-content", 10000);
    await app.waitFor("diagnostics");
    await app.press("diagnostics");
    await app.waitFor("close-diagnostics");
    await app.press("close-diagnostics");
    await app.press("nav-home");
    await app.waitFor("latest-photo");
  }
}, 90000);

test("keeps a fresh toolbar clear when automatic updates are off and opens the regional changelog on upgrade", async () => {
  for (const cn of [true,false]) {
    let checks = 0;
    const detail = cn ? "缩略图已修复" : "Thumbnail fixes";
    const app = await open("./App.tsx", {platform:"windows",width:1050,height:710,locale:cn?"en-US":"zh-CN",
      modules: {"wallpaper-native": {"Library.source":cn?"GitCode":"GitHub","Library.refresh":"",
        "Library.preferences":JSON.stringify({language:"system",theme_preference:"system",auto_update_enabled:false}),
        "Library.checkUpdate":() => { checks++; return JSON.stringify({state:"current"}); },
        "Library.installedNotes":JSON.stringify({version:"0.3.1",cn,text:detail})}}});
    await app.waitFor(detail);
    await app.press(cn ? "完成" : "Done");
    expect(app.layout("toolbar-update")).toBe(null);
    expect(checks).toBe(0);
  }
});

test("tray sync keeps fetching new days without rebuilding the hidden gallery", async () => {
  let reads = 0, revisionChecks = 0, syncs = 0;
  const app = await open("./App.tsx", { platform: "windows", width: 920, height: 680, clock: {},
    modules: { "wallpaper-native": {
      "Library.source": "GitHub", "Library.trayAvailable": true,
      "Library.preferences": JSON.stringify({ background_resident_enabled: true, auto_update_enabled: false }),
      // Incrementing mocked revisions exercise the same merge path after a hidden refresh.
      "Library.catalogRevision": () => ++revisionChecks,
      "Library.catalog": () => {
        reads++;
        return JSON.stringify([{ date: "2026-12-01", headline: "Day",
          description: "", thumbnail: "", preview: "" }]);
      },
      "Library.refresh": () => { syncs++; return ""; },
    } },
  });
  await app.waitFor("latest-photo");
  const period = 30 * 60 * 1000 + 1;
  await app.waitUntil(() => syncs === 1 && revisionChecks === 2);
  await app.clock!.fastForward(period);
  await app.waitUntil(() => syncs === 2 && revisionChecks === 3);
  const visibleReads = reads;
  await app.window("main").pressClose();
  await app.waitUntil(() => app.window("main").state()?.visible === false);
  for (let i = 0; i < 2; i++) await app.clock!.fastForward(period);
  expect(syncs).toBe(4);
  expect(revisionChecks).toBe(3);
  expect(reads).toBe(visibleReads);
});

test("reopening at the tray trim boundaries keeps the latest catalog and preview usable", async () => {
  let syncs = 0, revisions = 0, reads = 0;
  const areas: number[] = [], idles: number[] = [];
  const app = await open("./App.tsx", {
    platform: "windows", width: 930, height: 680, clock: {},
    modules: { "wallpaper-native": {
      "Library.source": "GitHub", "Library.trayAvailable": true,
      "Library.preferences": JSON.stringify({background_resident_enabled:true, auto_update_enabled:false,photo_motion:"off"}),
      "Library.catalogRevision": () => ++revisions,
      "Library.catalog": () => {
        reads++;
        return JSON.stringify([{date: "2026-12-" + (10 + syncs), headline: "Sunrise " + syncs,
          description: "", thumbnail: "", preview: ""}]);
      },
      "Library.refresh": () => { syncs++; return ""; },
      "Library.galleryViewport": (area:number) => { areas.push(area); },
      "Library.galleryIdle": (mib:number) => { idles.push(mib); return true; },
    } },
  });
  await app.waitFor("latest-photo");
  await app.waitUntil(() => syncs === 1 && revisions >= 2 && areas.length > 0);
  await app.clock!.fastForward(30 * 60 * 1000 - 150);
  for (const ms of [159,160,319,320,321,419,420,599,600,601,999,1000,1001,1299,1301,1519,1520,1521,1801]) {
    const prior = reads;
    const trims = areas.filter(n => n === 0).length;
    const beforeIdle = idles.length;
    await app.window("main").pressClose();
    await app.waitUntil(() => app.window("main").state()?.visible === false);
    await app.clock!.runFor(ms);
    expect(reads).toBe(prior);
    expect(idles.length).toBe(beforeIdle + (ms >= 320 ? 1 : 0));
    if (ms >= 320) expect(idles[beforeIdle]).toBe(8);
    expect(areas.filter(n => n === 0).length).toBe(trims + (ms >= 1000 ? 1 : 0));
    await app.reopen();
    await app.waitUntil(() => app.window("main").state()?.visible === true && reads > prior);
    await app.clock!.runFor(1600);
    expect(areas.filter(n => n === 0).length).toBe(trims + (ms >= 1000 ? 1 : 0));
    expect(areas[areas.length-1] > 0).toBe(true);
    await app.waitFor("latest-photo");
    await app.press("latest-photo");
    await app.waitFor("close-preview");
    await app.keyboard.press("escape");
    await app.waitFor("close-preview",{state:"gone"});
  }
  expect(syncs).toBe(2);
}, 60000);

test("pins the same photo and row offset when the tray adds newer days and columns change", async () => {
  const data = Array.from({length: 190}, (_, i) => ({
    date: new Date(Date.UTC(2026, 11, 1 - i)).toISOString().slice(0, 10),
    headline: "View " + i, description: "", thumbnail: "", preview: "",
  }));
  let start = 13, checks = 0, reads = 0;
  const app = await open("./App.tsx", {
    platform: "windows", width: 1120, height: 720, reducedMotion: true, clock: {},
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.trayAvailable": true,
      "Library.preferences": JSON.stringify({background_resident_enabled:true, auto_update_enabled:false}),
      "Library.catalogRevision": () => ++checks,
      "Library.catalog": () => { reads++; return JSON.stringify(data.slice(start)); },
    } },
  });
  await app.waitFor("latest-photo");
  await app.scroll("wallpaper-grid", 1820);
  await app.waitFor("gallery-top");
  await app.clock!.runFor(350);
  const gridY = () => app.layout("wallpaper-grid")!.y;
  const anchor = data.find(p => {
    const card = app.layout("photo-" + p.date);
    return card && card.y <= gridY() + 3 && card.y + card.height + 28 > gridY();
  });
  if (!anchor) throw new Error("No card crossed the start of the viewport");
  const id = "photo-" + anchor.date;
  const initial = app.layout(id)!.y - gridY();
  const checkRow = (stage: string) => {
    const bounds = app.layout(id);
    if (!bounds || Math.abs(bounds.y - gridY() - initial) > 3)
      throw new Error(stage + " lost " + id + ", offset " + initial + " -> " + (bounds && bounds.y - gridY()));
  };
  const before = reads;
  await app.window("main").pressClose();
  await app.waitUntil(() => app.window("main").state()?.visible === false);
  start = 0;
  await app.clock!.runFor(2000);
  expect(reads).toBe(before);
  await app.reopen();
  await app.waitUntil(() => app.window("main").state()?.visible === true && reads > before);
  await app.waitUntil(() => app.texts().includes("190"));
  await app.clock!.runFor(500);
  checkRow("new archive");
  for (const width of [1390, 1120]) {
    await app.setViewport(width, 720);
    await app.clock!.runFor(350);
    checkRow("width " + width);
  }
  await app.press("gallery-top");
  await app.waitFor("latest-photo");
  await app.press("latest-photo");
  await app.waitFor("close-preview");
  expect(app.texts().some(line => line.includes(data[0].date))).toBe(true);
});

test("memory pressure skips the intermediate tray budget and only trims once per hide", async () => {
  const areas: number[] = [];
  const app = await open("./App.tsx", {
    platform:"windows",width:930,height:680,clock:{},
    modules:{"wallpaper-native":{
      "Library.source":"", "Library.trayAvailable":true,
      "Library.preferences":JSON.stringify({background_resident_enabled:true,auto_update_enabled:false}),
      "Library.galleryViewport":(area:number)=>{ areas.push(area); },
      "Library.galleryIdle":false,
    }},
  });
  await app.waitFor("latest-photo");
  await app.window("main").pressClose();
  await app.clock!.runFor(321);
  expect(areas[areas.length-1]).toBe(0);
  await app.clock!.runFor(2000);
  expect(areas.filter(n=>n===0).length).toBe(1);
  await app.reopen();
  await app.waitFor("latest-photo");
  expect(areas[areas.length-1] > 0).toBe(true);
});

test("minimize to tray persists residency before hiding and keeps the window recoverable if saving fails", async () => {
  let resident=false, writes=0, fail=true;
  const prefs=()=>JSON.stringify({background_resident_enabled:resident,language:"english",theme_preference:"system",auto_update_enabled:false});
  const modules={"wallpaper-native":{
    "Library.source":"","Library.trayAvailable":true,"Library.preferences":prefs,"Library.logError":null,
    "Library.configure":(raw:string)=>{
      writes++;
      if(fail) throw Error("Preferences unavailable");
      const data=JSON.parse(raw);
      resident=data.background_resident_enabled===true;
      return prefs();
    },
  }};
  const app=await open("./App.tsx",{platform:"windows",width:920,height:680,modules});
  await app.waitFor("latest-photo");
  await app.window("main").pressClose();
  await app.press("minimize-to-tray");
  await app.waitFor("exit-prompt",{state:"gone"});
  expect(app.window("main").state()?.visible).toBe(true);
  expect(resident).toBe(false);
  fail=false;
  await app.window("main").pressClose();
  await app.press("minimize-to-tray");
  await app.waitUntil(()=>resident);
  await app.waitUntil(()=>app.window("main").state()?.visible===false);
  expect(writes).toBe(2);
  const reopened=await open("./App.tsx",{platform:"windows",width:920,height:680,modules});
  await reopened.waitFor("latest-photo");
  await reopened.window("main").pressClose();
  await reopened.waitUntil(()=>reopened.window("main").state()?.visible===false);
  expect(writes).toBe(2);
});

test("release notes split bilingual paragraphs, retain version numbers, wrap bullets and keep Done reachable", async () => {
  const text="## 新增\r\n- **视频** 导入与预览\r\n\r\n版本 0.3.6 已就绪。可用 BingWallpaperLib.exe 更新。\n" +
    "New in 0.3.6. Open the library.\n" + "• A longer release note for accessibility checks.\n".repeat(18);
  const app=await open("./App.tsx",{platform:"windows",width:970,height:675,locale:"en-US",
    modules:{"wallpaper-native":{"Library.source":"GitHub","Library.refresh":"",
      "Library.preferences":JSON.stringify({language:"system",ui_font_size:18,theme_preference:"system",auto_update_enabled:false}),
      "Library.installedNotes":JSON.stringify({version:"0.3.6",cn:false,text})}}});
  await app.waitFor("close-notes");
  const rows=["新增","视频 导入与预览","版本 0.3.6 已就绪。","可用 BingWallpaperLib.exe 更新。","New in 0.3.6.","Open the library."];
  for(let i=0;i<rows.length;i++) expect(app.texts("note-row-"+i)).toContain(rows[i]);
  for(const [width,height] of [[1000,680],[640,414],[360,320]]){
    await app.setViewport(width,height);
    const done=app.layout("close-notes")!, notes=app.layout("release-notes")!;
    expect(done.y+done.height<=height+1&&done.y>=0&&done.x+done.width<=width+1).toBe(true);
    expect(notes.height>=38&&notes.y+notes.height<=done.y+1).toBe(true);
  }
  await app.press("close-notes");
  await app.waitFor("close-notes",{state:"gone"});
});
