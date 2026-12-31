import { expect, open, test } from "nsh/test";

function fixture() {
  const state = {
    language: "english", theme_preference: "system", wallpaper_target: { type: "all", monitor_id: "" },
    startup_enabled: false, background_resident_enabled: false, periodic_task_enabled: false,
    auto_wallpaper_enabled: false, auto_wallpaper_hour: 23, auto_wallpaper_minute: 59,
    auto_wallpaper_exit_after_done: false, auto_wallpaper_source: "latest", auto_update_enabled: false,
    last_daily_wallpaper_completion: "", last_auto_wallpaper_date: "", periodic_daily_first_latest: true,
    periodic_interval_minutes: 60, periodic_wallpaper_source: "random_all", download_resolution: "original",
    download_filename: "", download_dir: null as string | null, smooth_wheel: true,
  };
  const get = () => JSON.stringify(state);
  const writes: Record<string, unknown>[] = [];
  function apply(raw: string) {
    const patch = JSON.parse(raw);
    writes.push(patch);
    Object.assign(state, patch);
    return get();
  }
  const modules = {
    "Library.source": "", "Library.preferences": get, "Library.configure": apply, "Library.configureSchedule": apply,
    "Library.repairTasks": "", "Library.tickDaily": () => state.last_daily_wallpaper_completion,
    "Library.trayAvailable": true, "Library.monitors": '[{"id":"screen-1","label":"Primary","width":1920,"height":1080}]',
    "Library.logError": "", "Library.favorites": "[]", "Library.downloadFolder": () => state.download_dir || "Default folder",
  };
  return { state, writes, get, apply, modules };
}
const options = { platform: "windows" as const, locale: "en-US", width: 1160, height: 1800, reducedMotion: true };

test("scrolls the clock dials, cancels drafts, and saves both components once", async () => {
  const f = fixture();
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": f.modules } });
  await app.press("nav-settings");
  await app.press("execution-time");
  await app.waitFor("time-minute-wheel");
  await app.scroll("time-minute-wheel", 28);
  await app.press("cancel-time");
  expect(f.writes).toEqual([]);
  expect(app.accessibility("execution-time")?.name).toBe("23:59");
  await app.press("execution-time");
  await app.scroll("time-hour-wheel", 28);
  await app.scroll("time-minute-wheel", 28);
  await app.press("save-time");
  await app.waitFor("cancel-time", { state: "gone" });
  expect(f.writes).toEqual([{ auto_wallpaper_hour: 0, auto_wallpaper_minute: 0 }]);
  await app.press("nav-home");
  await app.press("nav-settings");
  expect(app.accessibility("execution-time")?.name).toBe("00:00");
  await app.press("execution-time");
  await app.scroll("time-minute-wheel", -28);
  await app.press("save-time");
  await app.waitUntil(() => f.state.auto_wallpaper_minute === 59);
  expect(f.state.auto_wallpaper_hour).toBe(0);
});

test("changes daily scheduling from its row, track and drag and restores the switch on rejection", async () => {
  const f = fixture();
  let reject = false, requests = 0, manual = 0;
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": { ...f.modules,
    "Library.configureSchedule": (raw: string) => {
      requests++;
      if (reject) throw Error("Scheduler unavailable");
      return f.apply(raw);
    }, "Library.changeNow": () => { manual++; },
  } } });
  await app.press("nav-settings");
  await app.press("daily-enabled-track");
  await app.waitUntil(() => app.accessibility("daily-enabled")?.checked === "true");
  expect(f.state.auto_wallpaper_enabled).toBe(true);
  await app.press("daily-enabled");
  await app.waitUntil(() => !f.state.auto_wallpaper_enabled);
  await app.drag("daily-enabled-track", { x: 16 });
  await app.waitUntil(() => f.state.auto_wallpaper_enabled);
  reject = true;
  await app.press("daily-enabled-track");
  await app.waitUntil(() => app.accessibility("daily-enabled")?.checked === "true");
  expect(requests).toBe(4);
  expect(f.state.auto_wallpaper_enabled).toBe(true);
  await app.press("change-now");
  expect(manual).toBe(1);
  expect(app.quit()).toBe(false);
});

test("retains the last daily choice through repeated presses and reopening settings", async () => {
  const f = fixture();
  const app = await open("./App.tsx", { ...options, clock: {}, modules: { "wallpaper-native": f.modules } });
  await app.press("nav-settings");
  for (let i = 0; i < 12; i++) {
    await app.press(i % 2 ? "daily-enabled" : "daily-enabled-track");
    expect(app.accessibility("daily-enabled")?.checked).toBe(i % 2 ? "false" : "true");
  }
  await app.press("nav-home");
  await app.press("nav-settings");
  expect(app.accessibility("daily-enabled")?.checked).toBe("false");
  expect(f.state.auto_wallpaper_enabled).toBe(false);
  expect(f.state.periodic_task_enabled).toBe(false);
  expect(f.state.auto_wallpaper_hour).toBe(23);
  expect(f.state.auto_wallpaper_minute).toBe(59);
});

test("observes an external daily success after a preferences write and ignores old or skipped runs", async () => {
  const f = fixture();
  Object.assign(f.state, { auto_wallpaper_enabled: true, auto_wallpaper_exit_after_done: true,
    last_auto_wallpaper_date: "2026-12-03", last_daily_wallpaper_completion: "previous-success" });
  const app = await open("./App.tsx", { ...options, clock: {}, modules: { "wallpaper-native": f.modules } });
  expect(app.quit()).toBe(false);
  await app.press("nav-settings");
  f.state.last_daily_wallpaper_completion = "new-success";
  await app.press("show-fps");
  await app.clock!.fastForward(60010);
  expect(app.quit()).toBe(true);
});

test("keeps the window open when automatic exit is disabled and when the scheduled attempt fails", async () => {
  const f = fixture();
  f.state.auto_wallpaper_enabled = true;
  let receipt = "", fail = false;
  const app = await open("./App.tsx", { ...options, clock: {}, modules: { "wallpaper-native": { ...f.modules,
    "Library.tickDaily": () => { if (fail) throw Error("Cannot apply wallpaper"); return receipt; },
  } } });
  await app.press("nav-settings");
  receipt = "finished";
  await app.clock!.fastForward(60010);
  expect(app.quit()).toBe(false);
  await app.press("exit-after-daily");
  await app.waitUntil(() => f.state.auto_wallpaper_exit_after_done);
  fail = true;
  await app.clock!.fastForward(60010);
  expect(app.quit()).toBe(false);
  fail = false;
  await app.clock!.fastForward(60010);
  expect(app.quit()).toBe(false);
});

test("keeps startup consistent with a periodic task, including registration failure", async () => {
  const f = fixture();
  const startup: boolean[] = [];
  let reject = true;
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": { ...f.modules,
    "Library.configureStartup": (enabled: boolean) => { startup.push(enabled); },
    "Library.configureSchedule": (raw: string) => {
      if (reject) throw Error("Cannot register task");
      if (JSON.parse(raw).periodic_task_enabled) f.state.startup_enabled = false;
      return f.apply(raw);
    },
  } } });
  await app.press("nav-settings");
  await app.press("startup");
  await app.waitUntil(() => f.state.startup_enabled);
  await app.press("periodic-enabled");
  await app.waitUntil(() => startup.length === 3);
  expect(startup).toEqual([true, false, true]);
  expect(app.accessibility("periodic-enabled")?.checked).toBe("false");
  expect(app.accessibility("startup")?.checked).toBe("true");
  reject = false;
  await app.press("periodic-enabled");
  await app.waitUntil(() => f.state.periodic_task_enabled);
  expect(app.accessibility("startup")?.disabled).toBe(true);
  expect(f.state.startup_enabled).toBe(false);
  await app.press("periodic-enabled");
  await app.waitUntil(() => !f.state.periodic_task_enabled);
  expect(app.accessibility("startup")?.disabled).toBe(false);
});

test("applies appearance, monitor, source and interval controls to the intended preferences", async () => {
  const f = fixture();
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": f.modules } });
  await app.press("nav-settings");
  const pick = async (id: string, item: string) => {
    await app.press(id);
    await app.press(item);
  };
  for (const [label, value] of [["Dark","dark"],["Light","light"],["System","system"]]) {
    await pick("theme", label);
    expect(f.state.theme_preference).toBe(value);
  }
  await app.press("smooth-wheel");
  expect(f.state.smooth_wheel).toBe(false);
  for (const [label, value] of [["4K · 3840×2160","four_k"],["2K · 2560×1440","two_k"],["1K · 1920×1080","one_k"],["Original UHD","original"]]) {
    await pick("resolution", label);
    expect(f.state.download_resolution).toBe(value);
  }
  await app.press("label:Refresh");
  await pick("monitor-target", "Display 1 · 1920×1080");
  expect(f.state.wallpaper_target).toEqual({ type: "monitor", monitor_id: "screen-1" });
  await pick("monitor-target", "Sync all displays");
  expect(f.state.wallpaper_target).toEqual({ type: "all" });
  await app.press("background-resident");
  expect(f.state.background_resident_enabled).toBe(true);
  for (const [title, value] of [["Random from favorites","random_favorites"],["Random from all history","random_all"],["Latest daily wallpaper","latest"]]) {
    await pick("daily-source", title);
    expect(f.state.auto_wallpaper_source).toBe(value);
  }
  await pick("periodic-source", "Random from favorites");
  expect(f.state.periodic_wallpaper_source).toBe("random_favorites");
  await app.press("periodic-first-latest");
  expect(f.state.periodic_daily_first_latest).toBe(false);
  for (const input of ["0", "1440", "23.5", "1", "1439"]) {
    await app.clear("periodic-interval");
    expect(app.accessibility("save-interval")?.disabled).toBe(true);
    await app.type("periodic-interval", input);
    const valid = input === "1" || input === "1439";
    expect(app.accessibility("save-interval")?.disabled).toBe(!valid);
    if (valid) {
      await app.press("save-interval");
      expect(f.state.periodic_interval_minutes).toBe(Number(input));
    }
  }
});

test("leaves a newer folder draft alone when a disk read returns late", async () => {
  const f = fixture();
  let finish: ((value: string) => void) | undefined;
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": { ...f.modules,
    "Library.downloadFolder": () => new Promise<string>(resolve => { finish = resolve; }),
  } } });
  await app.press("nav-settings");
  await app.waitUntil(() => !!finish);
  await app.type("folder-path", "E:\\相册");
  finish!("D:\\Previous");
  finish = undefined;
  await app.press("save-folder");
  await app.waitUntil(() => !!finish);
  await app.clear("folder-path");
  await app.type("folder-path", "E:\\壁纸");
  finish!("E:\\相册");
  await app.setViewport(1180, 1760);
  expect(app.value("folder-path")).toBe("E:\\壁纸");
  expect(f.writes).toEqual([{ download_dir: "E:\\相册" }]);
});


test("routes storage, cache, region, update and project actions, including folder dialog cancellation", async () => {
  const f = fixture();
  let folder: string | null = null, region = "international", reads = 0, clears = 0, checks = 0;
  const opened: string[] = [];
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": { ...f.modules,
    "Library.openLocation": (where: string) => { opened.push(where); },
    "Library.setSource": (value: string) => { region = value; },
    "Library.regionPreference": "international", "Library.source": "GitHub",
    "Library.refresh": () => { reads++; return ""; },
    "Library.clearThumbnailCache": () => { clears++; },
    "Library.checkUpdate": () => { checks++; return JSON.stringify({ state: "current" }); },
  }, "nsh/desktop": { "FileDialog.openFolder": () => folder } } });
  await app.press("nav-settings");
  await app.press("choose-folder");
  expect(f.state.download_dir).toBe(null);
  folder = "D:\\Wallpapers";
  await app.press("choose-folder");
  expect(f.state.download_dir).toBe(folder);
  await app.clear("folder-path");
  await app.type("folder-path", "E:\\Images");
  await app.press("save-folder");
  expect(f.state.download_dir).toBe("E:\\Images");
  await app.press("label:Open folder");
  await app.press("default-folder");
  expect(f.state.download_dir).toBe(null);
  for (const [label, value] of [["GitCode · CN","cn"],["GitHub","international"],["Follow system","auto"]]) {
    await app.press("settings-region");
    await app.press(label);
    expect(region).toBe(value);
  }
  const before = reads;
  await app.press("label:Refresh wallpaper list");
  await app.waitUntil(() => reads > before);
  await app.press("label:Clear wallpaper cache");
  await app.waitUntil(() => clears === 1 && reads > before + 1);
  await app.press("check-update");
  await app.waitUntil(() => checks === 1);
  await app.press("automatic-updates");
  await app.waitUntil(() => checks === 2 && f.state.auto_update_enabled);
  await app.press("label:View release notes");
  await app.press("label:Project home");
  expect(opened).toEqual(["folder","releases","project"]);
});

test("previews the real issue 6 name, keeps drafts through resolution changes, saves and resets", async () => {
  const f = fixture();
  const id = "spotlight-384f93c3ebc5af6be92140684793bdc8b7c30cb89a52923f4fd170f11bfbbcdf";
  const row = { date:"2026-12-11", headline:"Get your steppes in", description:"", thumbnail:"", preview:"" };
  const app = await open("./App.tsx", { ...options, modules: { "wallpaper-native": { ...f.modules,
    "Library.catalog": JSON.stringify([row, { ...row, id, width:3840, height:2160 }]),
    "Library.spotlightPreview": () => "", "Library.spotlightThumbnail":() => "", "Library.spotlightPoster":"",
  } } });
  await app.waitFor("collection-spotlight");
  await app.press("collection-spotlight");
  await app.press("nav-settings");
  await app.waitFor("filename-template");
  await app.waitUntil(() => app.texts().includes("2026-12-11_Get your steppes in.uhd.jpg"));
  await app.press("toolbar-filename-fields");
  await app.press("Date and title  {date}-{title}");
  await app.waitUntil(() => app.texts().includes("2026-12-11-Get your steppes in.jpg"));
  await app.press("resolution");
  await app.press("2K · 2560×1440");
  await app.press("save-filename");
  await app.waitUntil(() => f.state.download_filename === "{date}-{title}");
  await app.clear("filename-template");
  await app.type("filename-template", "../unsafe");
  await app.waitUntil(() => app.texts().includes("Invalid file name or field"));
  expect(app.accessibility("save-filename")?.disabled).toBe(true);
  expect(f.state.download_filename).toBe("{date}-{title}");
  await app.clear("filename-template");
  await app.type("filename-template", "{source}-{date}-{resolution}");
  await app.waitUntil(() => app.texts().includes("Windows Spotlight-2026-12-11-2K.jpg"));
  await app.keyboard.press("enter");
  await app.waitUntil(() => f.state.download_filename === "{source}-{date}-{resolution}");
  await app.press("default-filename");
  await app.waitUntil(() => f.state.download_filename === "");
  await app.waitUntil(() => app.texts().includes("2026-12-11_Get your steppes in.jpg"));
  expect(f.writes.filter(change => "download_filename" in change).length).toBe(3);
});
