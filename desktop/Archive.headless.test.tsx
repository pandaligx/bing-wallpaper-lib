import { expect, open, test } from "nsh/test";

for (const scenario of ["reuse", "hero", "portable"] as const) {
  test("retires only unused preview pixels · " + scenario, async () => {
    const image = (color: string) => "data:image/svg+xml," + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="' + color + '"/></svg>');
    const shared = image("green");
    const pictures = [scenario === "hero" ? shared : "", shared, scenario === "portable" ? image("blue") : shared];
    const items = pictures.map((preview, i) => ({
      date: "2026-12-0" + (3 - i), headline: "Forest " + i, description: "", credit: "Photo " + i, thumbnail: "", preview,
    }));
    let releases = 0, trims = 0;
    const app = await open("./App.tsx", {
      platform: scenario === "portable" ? "linux" : "windows",
      width: 1050, height: 720, reducedMotion: true, clock: {},
      modules: { "wallpaper-native": {
        "Library.source": "", "Library.catalog": JSON.stringify(items), "Library.favorites": "[]",
        "Library.preferences": JSON.stringify({ photo_motion: "off", wallpaper_target: {} }),
        "Library.hostOs": scenario === "portable" ? "linux" : "windows",
        "Library.releaseImage": scenario === "portable" ? false : (url: string) => {
          if (url === shared) releases++;
          return true;
        },
        "Library.trimImages": () => { trims++; },
      } },
    });
    await app.waitFor("photo-" + items[1].date);
    await app.press("photo-" + items[1].date);
    await app.waitUntil(() => app.texts().includes("Photo 1"));
    await app.clock!.runFor(35);
    await app.keyboard.press("right");
    await app.waitUntil(() => app.texts().includes("Photo 2"));
    await app.clock!.runFor(20);
    await app.clock!.runFor(250);
    expect(releases).toBe(0);
    expect(trims).toBe(0);
    await app.keyboard.press("escape");
    await app.waitFor("close-preview", { state: "gone" });
    await app.clock!.runFor(20);
    await app.clock!.runFor(250);
    expect(releases).toBe(scenario === "reuse" ? 1 : 0);
    expect(trims).toBe(scenario === "portable" ? 1 : 0);
    if (scenario === "hero") {
      await app.press("nav-settings");
      await app.clock!.runFor(250);
      expect(releases).toBe(1);
    }
  });
}

test("switches catalogues and previews two Spotlight originals collected on the same date", async () => {
  const date = "2026-12-03";
  const first = "spotlight-" + "a".repeat(64), second = "spotlight-" + "b".repeat(64);
  const items = [
    { date, headline: "Bing daily" },
    { date, id: first, headline: "Iceland", credit: "Photographer A" },
    { date, id: second, headline: "Spain", credit: "Photographer B" },
  ].map(p => ({ ...p, description: "", thumbnail: "", preview: "" }));
  const app = await open("./App.tsx", { platform: "windows", width: 1160, height: 800,
    reducedMotion: true, modules: {"wallpaper-native": {"Library.source": "",
      "Library.catalog": JSON.stringify(items), "Library.favorites": "[]"}} });
  await app.waitFor("photo-" + date);
  const a = app.layout("collection-bing")!, b = app.layout("collection-spotlight")!;
  expect(b.y >= a.y + a.height).toBe(true);
  expect(a.y >= app.layout("nav-home")!.y + app.layout("nav-home")!.height).toBe(true);
  expect(b.x + b.width <= app.layout("wallpaper-grid")!.x).toBe(true);
  await app.press("nav-home");
  await app.waitFor("collection-bing", {state:"gone"});
  await app.press("nav-home");
  await app.press("collection-spotlight");
  await app.waitFor("photo-" + first);
  await app.waitFor("photo-" + second);
  await app.waitFor("photo-" + date, { state: "gone" });
  await app.waitFor("hero-favorite-" + first);
  await app.waitFor("hero-favorite-" + date, { state: "gone" });
  await app.press("photo-" + first);
  await app.waitUntil(() => app.texts().includes("Photographer A"));
  await app.keyboard.press("right");
  await app.waitUntil(() => app.texts().includes("Photographer B"));
  await app.keyboard.press("escape");
  await app.waitFor("close-preview", { state: "gone" });
  await app.press("collection-bing");
  await app.waitFor("photo-" + date);
  await app.waitFor("photo-" + second, { state: "gone" });
  await app.press("nav-back");
  await app.waitFor("photo-" + first);
  await app.press("nav-forward");
  await app.waitFor("photo-" + date);
  await app.setViewport(520, 480);
  await app.press("nav-home");
  await app.press("collection-spotlight");
  await app.waitFor("photo-" + first);
});

test("keeps every same-day Spotlight slide within the two-week window", async () => {
  const id = (n: number) => "spotlight-" + n.toString(16).padStart(64, "0");
  const dates = [...Array(119).fill("2026-12-03"), "2026-11-20", "2026-11-19"];
  const items = [
    { date: dates[0], headline: "Daily" },
    ...dates.map((date, i) => ({ date, id: id(i), headline: "Scene " + i })),
  ].map(p => ({ ...p, description: "", preview: "", thumbnail: "" }));
  // These synthetic IDs are absent from the bundled posters. Use the async
  // tile path for distinct images. A mocked function always returns a promise,
  // whereas spotlightPoster is a synchronous string on a real host.
  const tile = (key: string) => "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="#' +
    key.slice(-6) + '"/></svg>');
  const app = await open("./App.tsx", {
    platform: "windows", width: 1160, height: 780, clock: {}, reducedMotion: true,
    modules: { "wallpaper-native": {
      "Library.catalog": JSON.stringify(items), "Library.source": "", "Library.favorites": "[]",
      "Library.spotlightPoster": "", "Library.spotlightPreview": tile, "Library.spotlightThumbnail": tile,
    } },
  });
  await app.waitFor("photo-" + dates[0]);
  await app.press("collection-spotlight");
  await app.waitFor("hero-favorite-" + id(0));
  await app.press("hero-prev");
  await app.clock!.runFor(650);
  await app.waitFor("hero-favorite-" + id(119));
  await app.press("hero-prev");
  await app.clock!.runFor(650);
  await app.waitFor("hero-favorite-" + id(118));
  await app.press("hero-next");
  await app.clock!.runFor(650);
  await app.press("hero-next");
  await app.clock!.runFor(650);
  await app.waitFor("hero-favorite-" + id(0));
});

test("reveals original resolution only on the hovered Bing or Spotlight image", async () => {
  const bing = {date:"2026-12-03",headline:"Bing",description:"",thumbnail:"",preview:""};
  const sizes = [[1920,1080,"1K"],[2560,1440,"2K"],[3840,2160,"UHD"],[7680,4320,"UHD"]] as const;
  const spot = sizes.map(([width,height],i) => ({...bing,id:"spotlight-" + String(i + 1).repeat(64),width,height}));
  const settings = {language:"english", theme_preference:"system", download_resolution:"original",
    wallpaper_target:{type:"all"}, auto_wallpaper_hour:8, auto_wallpaper_minute:0, periodic_interval_minutes:60};
  const app = await open("./App.tsx",{platform:"windows",locale:"en-US",width:1160,height:900,reducedMotion:true,
    modules:{"wallpaper-native":{"Library.source":"","Library.catalog":JSON.stringify([bing,...spot]),
      "Library.preferences":() => JSON.stringify(settings),
      "Library.configure":(patch: string) => JSON.stringify(Object.assign(settings, JSON.parse(patch))),
      "Library.bingOriginalSize":"[2560,1440]"}}});
  const assertHover = async (key: string, label: string) => {
    await app.waitFor("quality-" + key,{state:"gone"});
    await app.hover("photo-" + key);
    await app.waitFor("quality-" + key);
    expect(app.accessibility("quality-" + key)?.name).toBe(label);
    await app.hover("nav-home");
    await app.waitFor("quality-" + key,{state:"gone"});
  };
  await app.waitFor("photo-" + bing.date);
  await assertHover(bing.date, "2K · 2560 × 1440");
  await app.press("collection-spotlight");
  await app.waitFor("spotlight-uhd",{state:"gone"});
  for (const [i,p] of spot.entries()) {
    await assertHover(p.id, sizes[i][2] + " · " + p.width + " × " + p.height);
  }
  for (const [option, cap] of [["4K · 3840×2160","4K"],["2K · 2560×1440","2K"],["1K · 1920×1080","1K"],["Original UHD","UHD"]]) {
    await app.press("nav-settings");
    await app.press("resolution");
    await app.press(option);
    await app.press("collection-spotlight");
    await assertHover(spot[2].id, cap + " · 3840 × 2160");
    await assertHover(spot[0].id, "1K · 1920 × 1080");
    await app.press("collection-bing");
    await assertHover(bing.date, (cap === "1K" ? "1K" : "2K") + " · 2560 × 1440");
    await app.press("collection-spotlight");
  }
  await app.hover("latest-photo");
  await app.waitFor("hero-quality");
  await app.hover("nav-home");
  await app.waitFor("hero-quality",{state:"gone"});
  await app.press("photo-" + spot[0].id);
  await app.waitFor("close-preview");
  await app.keyboard.press("escape");
  await app.waitFor("close-preview",{state:"gone"});
});

test("interrupts an opening preview and restores its gallery entry", async () => {
  const items = ["2026-04-02", "2026-04-01"].map(date => ({
    date, headline: date, description: "Archive detail " + date, thumbnail: "", preview: "",
  }));
  const app = await open("./App.tsx", {platform:"windows", width:1100, height:740, reducedMotion:false,
    modules: {"wallpaper-native": {"Library.source":"", "Library.catalog":JSON.stringify(items)}}});
  await app.waitFor("photo-2026-04-02");
  await app.press("photo-2026-04-02");
  await app.waitFor("preview-picture-motion");
  await app.keyboard.press("escape");
  await app.waitFor("close-preview", {state:"gone"});
  await app.keyboard.press("enter");
  await app.waitFor("close-preview");
  await app.keyboard.press("right");
  await app.waitUntil(() => app.texts().includes("2026-04-01 · Archive detail 2026-04-01"));
  for (const [width, height] of [[920, 800], [1110, 800], [920, 800], [1900, 520]]) {
    await app.setViewport(width, height);
    const frame = app.layout("preview-image")!;
    const limit = Math.min(width - 32, (height - 108) * 16 / 9, 1400);
    expect(Math.abs(frame.width - limit)).toBeLessThan(2);
    expect(Math.abs(frame.height - limit * 9 / 16)).toBeLessThan(2);
    expect(Math.abs(frame.x + frame.width / 2 - width / 2)).toBeLessThan(2);
  }
  await app.press("preview-backdrop", {position:{x:3,y:3}});
  await app.waitFor("close-preview", {state:"gone"});
  await app.waitFor("latest-photo");
});

test("starts on the newest date and wraps within its two calendar weeks", async () => {
  // Cross a month and leave a gap. March 18 is exactly fourteen days before the latest photo.
  const dates = ["2026-04-01", "2026-03-31", "2026-03-22", "2026-03-19", "2026-03-18"];
  const items = dates.map((date) => ({ date, headline: "A photo", description: "", thumbnail: "", preview: "" }));
  const app = await open("./App.tsx", {
    platform: "windows", width: 1160, height: 780, clock: {}, reducedMotion: true,
    modules: { "wallpaper-native": { "Library.catalog": JSON.stringify(items), "Library.source": "" } },
  });
  await app.waitFor("hero-date");
  const caption = () => app.accessibility("hero-date")?.name;
  expect(caption()).toBe(dates[0]);
  await app.hover("latest-photo");
  await app.press("hero-prev");
  expect(caption()).toBe(dates[3]);
  await app.press("hero-next");
  expect(caption()).toBe(dates[0]);
  await app.press("hero-next");
  expect(caption()).toBe(dates[1]);
  const assertArrows = (side: "prev" | "next" | "none") => {
    expect(!!app.layout("hero-prev-arrow")).toBe(side === "prev");
    expect(!!app.layout("hero-next-arrow")).toBe(side === "next");
  };
  await app.hover("latest-photo");
  assertArrows("none");
  await app.hover("hero-next");
  assertArrows("next");
  await app.hover("hero-prev");
  assertArrows("prev");
  await app.hover("latest-photo");
  assertArrows("none");
  await app.hover("hero-next");
  await app.hover("nav-home");
  assertArrows("none");
  const center = app.layout("latest-photo")!;
  for (const id of ["hero-prev", "hero-next"]) {
    const side = app.layout(id)!;
    expect(side.height).toBeLessThan(center.height * 0.8);
    expect(side.width).toBeLessThan(center.width);
    expect(Math.abs(side.y + side.height / 2 - center.y - center.height / 2)).toBeLessThan(2);
  }
  for (const width of [1160, 2560, 620]) {
    await app.setViewport(width, 780);
    const grid = app.layout("wallpaper-grid")!;
    const left = app.layout("hero-prev")!;
    const right = app.layout("hero-next")!;
    expect(Math.abs(left.x - grid.x)).toBeLessThan(3);
    expect(Math.abs(right.x + right.width - grid.x - grid.width)).toBeLessThan(3);
    await app.waitFor("photo-" + dates[0]);
    const rail = app.layout("navigation-rail")!;
    const brand = app.layout("sidebar-brand")!;
    const back = app.layout("nav-back")!;
    expect(brand.y).toBeLessThan(4);
    expect(back.x).toBeGreaterThan(rail.x + rail.width);
    expect(back.y).toBeLessThan(brand.y + brand.height);
  }
});

test("rotates a partially visible hero and restarts the countdown after manual navigation", async () => {
  const catalog = Array.from({length: 90}, (_, i) => {
    const date = new Date(Date.UTC(2026, 10, 29 - i)).toISOString().slice(0, 10);
    return {date, headline: date, description: "", thumbnail: "", preview: ""};
  });
  const app = await open("./App.tsx", { platform: "windows", width: 1060, height: 660, clock: {}, reducedMotion: true,
    modules: { "wallpaper-native": { "Library.catalog": JSON.stringify(catalog), "Library.source": "" } }
  });
  await app.waitFor("hero-countdown");
  const caption = () => app.accessibility("hero-date")?.name;
  const selectorY = app.layout("collection-bing")!.y;
  await app.scroll("wallpaper-grid", 32);
  await app.waitFor("gallery-top");
  await app.hover("latest-photo");
  const before = caption();
  await app.clock!.runFor(4050);
  expect(caption()).toBe(catalog[1].date);
  expect(before).toBe(catalog[0].date);
  await app.clock!.runFor(3000);
  await app.press("hero-next");
  await app.clock!.runFor(2000);
  expect(caption()).toBe(catalog[2].date);
  await app.clock!.runFor(2050);
  expect(caption()).toBe(catalog[3].date);
  await app.scroll("wallpaper-grid", 800);
  expect(app.layout("collection-bing")!.y).toBe(selectorY);
  await app.clock!.runFor(5050);
  await app.press("gallery-top");
  await app.waitFor("hero-date");
  expect(caption()).toBe(catalog[3].date);
  await app.clock!.runFor(4050);
  expect(caption()).toBe(catalog[4].date);
  // At the exact boundary even one remaining pixel should keep the timer running.
  const height = app.layout("latest-photo")!.height;
  await app.scroll("wallpaper-grid", height - 1);
  await app.clock!.runFor(4050);
  await app.press("gallery-top");
  expect(caption()).toBe(catalog[5].date);
  await app.scroll("wallpaper-grid", height);
  await app.clock!.runFor(4050);
  await app.press("gallery-top");
  expect(caption()).toBe(catalog[5].date);
});

test("shows localized toolbar hints for both menu buttons", async () => {
  const app = await open("./App.tsx", { platform:"windows", locale:"en-US", width:960, height:660 });
  await app.waitFor("latest-photo", { timeout: 30000 });
  for (const [id, label] of [["theme", "Theme"], ["language", "Language"]]) {
    await app.hover("toolbar-" + id);
    await app.waitFor("hint-" + id);
    expect(app.accessibility("hint-" + id)?.name).toBe(label);
  }
});

test("keeps the partially scrolled first row when resizing across a column breakpoint", async () => {
  const app = await open("./App.tsx", { platform: "windows", width: 1020, height: 700 });
  await app.waitFor("latest-photo");
  await app.scroll("wallpaper-grid", 36);
  await app.waitFor("gallery-top");
  for (const width of [1240, 1020]) {
    await app.setViewport(width, 700);
    await app.waitFor("latest-photo");
    expect(!!app.layout("gallery-top")).toBe(true);
  }
});

test("centers a single column of settings while preserving the folder draft on resize", async () => {
  const app = await open("./App.tsx", { width: 1160, height: 780 });
  await app.waitFor("latest-photo");
  await app.press("nav-settings");
  await app.waitFor("folder-path");
  await app.type("folder-path", "unsaved-folder");
  const draft = app.value("folder-path");
  expect(draft?.includes("unsaved-folder")).toBe(true);
  for (const width of [1160, 2560, 620]) {
    await app.setViewport(width, 780);
    const groups = ["appearance", "storage", "desktop", "daily", "periodic", "maintenance"];
    const boxes = groups.map((group) => app.layout("group-" + group)!);
    expect(new Set(boxes.map((box) => Math.round(box.x))).size).toBe(1);
    expect(boxes.every((box, i) => !i || box.y >= boxes[i-1].y + boxes[i-1].height)).toBe(true);
    const grid = app.layout("settings-groups")!;
    const rail = app.layout("navigation-rail")!;
    expect(Math.abs((grid.x - rail.x - rail.width) - (width - grid.x - grid.width))).toBeLessThan(3);
    expect(Math.abs(app.layout("page-title")!.x - grid.x)).toBeLessThan(3);
    expect(app.value("folder-path")).toBe(draft);
  }
});

for (const target of ["one","two","all","lock"]) {
  test("a delayed desktop photo respects a newer selection on " + target, async () => {
    const dates = ["2026-11-26", "2026-11-25"];
    const selected: string[] = [], started: string[] = [], finished: string[] = [];
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const app = await open("./App.tsx", {platform:"windows",width:1180,height:830,modules:{
      "wallpaper-native":{
        "Library.catalog":JSON.stringify(dates.map(date => ({date,headline:date,description:"",preview:"",thumbnail:""}))),
        "Library.source":"", "Library.canApplyWallpaper":true, "Library.canApplyLockScreen":true,
        "Library.monitors":JSON.stringify([{id:"one",label:"Internal"},{id:"two",label:"External"}]),
        "Library.beginDownload":null, "Library.finishDownload":(date:string) => { finished.push(date); },
        "Library.downloadHistory":"[]", "Library.saveDownloadHistory":null, "Library.progress":"[]",
        "Library.download":async (date:string,apply:boolean) => {
          started.push(date);
          if (date === dates[0]) await first;
          if (apply) selected.push("unexpected");
          return JSON.stringify({ name:date+".jpg", folder:"fixture", path:"fixture/"+date+".jpg", reused:false });
        },
        "Library.applyLocalToMonitor":(name:string,id:string,folder:string) => { selected.push(folder+"/"+name+"@"+id); },
        "Library.downloadToLockScreen":(date:string) => {
          selected.push("lock");
          return JSON.stringify({path:"fixture/"+date+".jpg",reused:false});
        },
      }
    }});
    await app.waitFor("card-apply-" + dates[1]);
    const choose = async (date:string,id:string) => {
      const action = "card-apply-" + date;
      await app.press(action);
      await app.waitFor(action+"-"+id);
      await app.press(action+"-"+id);
    };
    await choose(dates[0],"one");
    await app.waitUntil(() => started.includes(dates[0]));
    if (target === "lock") await app.press("card-lock-" + dates[1]);
    else await choose(dates[1],target);
    await app.waitUntil(() => finished.includes(dates[1]));
    release();
    await app.waitUntil(() => finished.includes(dates[0]));
    const expected = [target === "lock" ? "lock" : "fixture/"+dates[1]+".jpg@"+(target === "all" ? "" : target)];
    if (target === "two" || target === "lock") expected.push("fixture/"+dates[0]+".jpg@one");
    expect(selected).toEqual(expected);
  });
}

test("acts directly on individual photos in the gallery, favorites and local folder", async () => {
  const photos = ["2026-11-26", "2026-11-25"].map((date) => ({
    date,
    headline: date,
    description: "Photo credit",
    thumbnail: "",
    preview: "",
  }));
  const transfers: [string, boolean][] = [];
  const applied: string[] = [];
  const locks: string[] = [];
  const file = "local.jpg";
  const longName = "A much longer wallpaper title ".repeat(6) + ".jpg";
  const app = await open("./App.tsx", {
    width: 1150,
    height: 840,
    modules: {
      "wallpaper-native": {
        "Library.catalog": JSON.stringify(photos),
        "Library.favorites": "[]",
        "Library.source": "",
        "Library.canApplyWallpaper": true,
        "Library.canApplyLockScreen": true,
        "Library.downloadToLockScreen": (date: string) => {
          locks.push(date);
          return JSON.stringify({ path: date + ".jpg", reused: true });
        },
        "Library.applyLocalLockScreen": (name: string, folder: string) => { locks.push(folder + "/" + name); },
        "Library.beginDownload": null,
        "Library.finishDownload": null,
        "Library.downloadHistory": "[]",
        "Library.saveDownloadHistory": null,
        "Library.favorite": JSON.stringify([photos[1].date]),
        "Library.download": (date: string, apply: boolean) => {
          transfers.push([date, apply]);
          return JSON.stringify({ path: date + ".jpg", name: date + ".jpg", folder: "fixture", reused: false });
        },
        "Library.localFiles": JSON.stringify({ folder: "fixture", names: [file, longName] }),
        "Library.localImage": () => "",
        "Library.localDetails": () => JSON.stringify({ width: 1920, height: 1080, bytes: 1048576 }),
        "Library.applyLocal": (name: string) => {
          applied.push(name);
        },
      },
    },
  });
  const date = photos[1].date;
  await app.waitFor("card-download-" + date);
  await app.press("card-download-" + date);
  await app.waitFor(date + ".jpg");
  await app.press("card-apply-" + photos[0].date);
  await app.waitUntil(() => transfers.length === 2 && applied.length === 1);
  expect(transfers).toEqual([
    [date, false],
    [photos[0].date, false],
  ]);
  expect(applied).toEqual([photos[0].date + ".jpg"]);
  applied.length = 0;
  await app.press("card-lock-" + date);
  await app.waitFor("Lock screen updated");
  await app.press("latest-photo");
  await app.press("lock-photo");
  await app.waitUntil(() => locks.length === 2);
  await app.press("close-preview");
  await app.waitFor("close-preview", { state: "gone" });
  await app.press("card-favorite-" + date);
  await app.press("nav-favorites");
  await app.waitFor("card-favorite-" + date);
  expect(app.accessibility("card-favorite-" + date)?.name).toBe("Cancel favorite");
  await app.press("nav-local");
  await app.waitFor("1920 × 1080 · 1.00 MiB");
  const small = app.layout("local-thumbnail-" + file)!;
  const large = app.layout("local-thumbnail-" + longName)!;
  expect(Math.abs(small.height - large.height)).toBeLessThan(1);
  expect(Math.abs(small.width - large.width)).toBeLessThan(1);
  await app.press("apply-local-" + file);
  await app.waitUntil(() => applied.length === 1);
  expect(applied).toEqual([file]);
  await app.press("lock-local-" + file);
  await app.press("label:Preview " + file);
  await app.press("lock-local-preview");
  await app.waitUntil(() => locks.length === 4);
  expect(locks).toEqual([date, photos[0].date, "fixture/" + file, "fixture/" + file]);
  expect(applied).toEqual([file]);
  expect(transfers.length).toBe(2);
  await app.press("close-local");
  await app.waitFor("close-local", { state: "gone" });
  await app.press("delete-local-" + file);
  await app.waitFor("role:alertdialog[Delete selected (1)?]");
  await app.press("cancel-delete");
  await app.waitFor("delete-local-" + file);
});

test("keeps a ten-thousand-item archive virtualized through scrolling and resizing", async () => {
  const items = Array.from({ length: 10000 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, 26 - i)).toISOString().slice(0, 10),
    headline: "Fixture " + i,
    description: "",
    thumbnail: "",
    preview: "",
  }));
  const app = await open("./App.tsx", {
    width: 1120,
    height: 740,
    modules: {
      "wallpaper-native": {
        "Library.catalog": JSON.stringify(items),
        "Library.favorites": "[]",
        "Library.source": "",
      },
    },
  });
  await app.waitFor("latest-photo", { timeout: 30000 });
  expect(app.texts().some((text) => text.startsWith("10000"))).toBe(true);
  expect(app.texts().filter((t) => t.startsWith("Fixture ")).length).toBeLessThan(250);
  await app.waitFor("page-title", { state: "gone" });
  await app.waitFor("gallery-top", { state: "gone" });
  await app.scroll("wallpaper-grid", 3600);
  await app.waitFor("gallery-top");
  await app.press("gallery-top");
  await app.waitFor("gallery-top", { state: "gone" });
  await app.press("navigation");
  await app.waitFor("year-2026", { state: "gone" });
  await app.press("navigation");
  await app.waitFor("year-2026");
  await app.setViewport(620, 640);
  expect(app.texts().filter((t) => t.startsWith("Fixture ")).length).toBeLessThan(250);
  expect(app.texts().filter((t) => t.startsWith("Fixture ")).length).toBeGreaterThan(0);
});

test("deleting a fresh download retires its thumbnail retry and allows downloading it again", async () => {
  const date = "2026-10-12", name = date + "_从铁轨到潮汐.uhd.jpg";
  const folder = "fixture/photos";
  const photo = { date, headline: "Mumbles", description: "", thumbnail: "", preview: "" };
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5WQAAAAASUVORK5CYII=";
  let present = false, downloads = 0, lateReads = 0, attempts = 0;
  const errors: string[] = [];
  const app = await open("./App.tsx", { width: 1100, height: 740, clock: {}, modules: {
    "wallpaper-native": {
      "Library.catalog": JSON.stringify([photo]), "Library.source": "",
      "Library.downloadHistory": "[]", "Library.saveDownloadHistory": null,
      "Library.beginDownload": null, "Library.finishDownload": null,
      "Library.download": () => { downloads++; present = true; return JSON.stringify({path: name, reused: false}); },
      "Library.localFiles": () => JSON.stringify({folder, names: present ? [name] : [], revisions: {[name]: "original"}}),
      "Library.localDetails": () => present ? JSON.stringify({width:32,height:18,bytes:512}) : null,
      "Library.localImage": () => {
        if (!present) { lateReads++; return null; }
        attempts++;
        if (downloads === 1) throw Error("temporary thumbnail read");
        return png;
      },
      "Library.deleteLocal": (raw: string, selectedFolder: string) => {
        expect(JSON.parse(raw)).toEqual({[name]: "original"}); expect(selectedFolder).toBe(folder);
        present = false;
        return JSON.stringify({deleted:[name],failed:[]});
      },
      "Library.logError": (error: string) => { errors.push(error); },
    },
  }});
  await app.waitFor("card-download-" + date);
  await app.press("card-download-" + date);
  await app.press("nav-local");
  await app.waitFor("delete-local-" + name);
  expect(attempts).toBeGreaterThan(0);
  await app.press("delete-local-" + name);
  await app.press("confirm-delete");
  await app.waitFor("delete-local-" + name, {state:"gone"});
  await app.clock!.runFor(1500);
  expect(lateReads).toBe(0);
  expect(errors).toEqual([]);
  await app.press("nav-home");
  await app.press("card-download-" + date);
  await app.press("nav-local");
  await app.waitFor("local-image-" + name);
  expect(downloads).toBe(2);
  expect(errors).toEqual([]);
});

test("local gallery requests its first two visible rows before offscreen thumbnails", async () => {
  const files = Array.from({ length: 29 }, (_, i) => "Photo-" + i + ".png");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5WQAAAAASUVORK5CYII=";
  const reads: string[] = [];
  const app = await open("./App.tsx", { platform: "windows", width: 1160, height: 780, modules: {
    "wallpaper-native": {
      "Library.source": "", "Library.localFiles": JSON.stringify({ folder: "fixture", names: files }),
      "Library.localImage": (name: string) => { reads.push(name); return png; },
      "Library.localDetails": () => JSON.stringify({width:3840,height:2160,bytes:1500}),
    },
  }});
  await app.waitFor("latest-photo");
  await app.press("nav-local");
  await app.waitFor("local-image-" + files[7]);
  expect(reads.slice(0,8)).toEqual(files.slice(0,8));
});

test("recovers a thumbnail on the same page and applies a one-time monitor selection", async () => {
  const files = Array.from({ length: 29 }, (_, i) => "Photo-" + i + ".png");
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5WQAAAAASUVORK5CYII=";
  let attempts = 0;
  const targets: string[] = [];
  const app = await open("./App.tsx", { platform:"windows", width: 1060, height:720, modules:{
    "wallpaper-native": { "Library.source":"", "Library.canApplyWallpaper":true,
      "Library.localFiles":JSON.stringify({ folder: "fixture", names: files }),
      "Library.localDetails": () => JSON.stringify({width:800,height:1000,bytes:1500}),
      "Library.localImage": (name: string) => {
        if (name === files[0] && ++attempts === 1) throw Error("transient read");
        return png;
      },
      "Library.monitors":JSON.stringify([{id:"one",label:"Internal"},{id:"two",label:"External"}]),
      "Library.applyLocalToMonitor": (_: string, monitor: string) => { targets.push(monitor); },
    }
  }});
  await app.waitFor("latest-photo");
  await app.press("nav-local");
  await app.waitFor("local-image-" + files[0]);
  expect(attempts).toBe(2);
  const apply = "apply-local-" + files[0];
  await app.hover(apply);
  await app.waitFor(apply + "-two");
  await app.press(apply + "-two");
  await app.waitUntil(() => targets.length === 1);
  await app.press(apply);
  await app.press(apply + "-all");
  expect(targets).toEqual(["two",""]);
  await app.press("label:Preview " + files[0]);
  await app.waitFor("close-local");
  const image = app.layout("preview-image")!;
  expect(Math.abs(image.width / image.height - 0.8)).toBeLessThan(0.02);
  await expect(app.press("preview-backdrop")).rejects.toMatchObject({code:"ERR_NSH_TEST_COVERED"});
  await app.waitFor("close-local");
  await app.press("preview-backdrop", {position:{x:4,y:4}});
  await app.waitFor("close-local", {state:"gone"});
  await app.press("label:Preview " + files[0]);
  await app.waitFor("close-local");
  const panel = app.layout("preview-empty-space")!;
  await app.press("preview-empty-space", {position:{x:4,y:panel.height-4}});
  await app.waitFor("close-local", {state:"gone"});
});

test("shares one pending Spotlight tile between the grid, carousel and viewer", async () => {
  const id = "spotlight-" + "d".repeat(64);
  const item = { id, date: "2026-12-11", headline: "Mountains", width: 3840, height: 2160,
    thumbnail: "", preview: "", description: "" };
  const pixel = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"/>');
  let calls = 0;
  let release!: (url: string) => void;
  const tile = new Promise<string>(resolve => { release = resolve; });
  const app = await open("./App.tsx", {
    platform: "windows", clock: {}, reducedMotion: true,
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.catalog": JSON.stringify([item]), "Library.favorites": "[]",
      // A post-release photo has no bundled card.
      "Library.spotlightPoster": "", "Library.spotlightPreview": () => pixel,
      "Library.spotlightThumbnail": () => { calls++; return tile; },
    } },
  });
  await app.press("collection-spotlight");
  await app.waitFor("photo-" + id);
  await app.clock!.runFor(120);
  await app.press("photo-" + id);
  await app.waitFor("preview-original");
  expect(calls).toBe(1);
  release(pixel);
  await app.press("close-preview");
  await app.waitFor("close-preview", { state: "gone" });
  await app.press("photo-" + id);
  await app.waitFor("preview-original");
  expect(calls).toBe(2);
});

test("centers the progress ring during a slow original and offers a retry on failure", async () => {
  const ids = ["a", "b", "c"].map(n => "spotlight-" + n.repeat(64));
  const items = ids.map((id, i) => ({
    id, date: "2026-04-0" + (4 - i), headline: "Scenery " + i, width:1920, height:1080,
    description:"", thumbnail:"", preview:"",
  }));
  // The first card also feeds the carousel. Hold only the modal request.
  const pixel = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="green"/></svg>');
  let tries = 0;
  const pending = "https://www.bing.com/slow.jpg";
  const app = await open("./App.tsx", {
    platform:"windows", width:1160, height:780, clock:{}, reducedMotion:true,
    network:{[pending]:{open:true}},
    modules: { "wallpaper-native": { "Library.source":"", "Library.catalog":JSON.stringify(items),
      "Library.favorites":"[]", "Library.spotlightPoster":pixel, "Library.spotlightThumbnail":() => pixel,
      "Library.spotlightPreview": (id: string) => id === ids[0] ? pixel : id === ids[1] ? pending : ++tries === 1 ? "" : "https://www.bing.com/retry.jpg",
    } },
  });
  await app.waitFor("collection-spotlight");
  await app.press("collection-spotlight");
  await app.waitFor("photo-" + ids[1]);
  await app.press("photo-" + ids[1]);
  await app.waitFor("preview-loading");
  for (const [w,h] of [[1160,780],[738,540],[1920,998]]) {
    await app.setViewport(w,h);
    const photo = app.layout("preview-image")!, ring = app.layout("preview-loading")!;
    expect(Math.abs(ring.x + ring.width / 2 - photo.x - photo.width / 2)).toBeLessThan(1.5);
    expect(Math.abs(ring.y + ring.height / 2 - photo.y - photo.height / 2)).toBeLessThan(1.5);
    expect(ring.width).toBe(ring.height);
  }
  await app.keyboard.press("right");
  await app.waitFor("retry-preview");
  await app.waitFor("preview-loading", {state:"gone"});
  await app.press("retry-preview");
  await app.waitFor("preview-original");
  await app.waitFor("preview-loading");
  expect(tries).toBe(2);
  expect(!!app.layout("retry-preview")).toBe(false);
  await app.failImages(pending);
  expect(!!app.layout("preview-loading")).toBe(true);
  await app.failImages("https://www.bing.com/retry.jpg");
  await app.waitFor("retry-preview");
  await app.waitFor("preview-loading", {state:"gone"});
  expect(!!app.layout("preview-quality")).toBe(false);
  await app.keyboard.press("escape");
  await app.waitFor("close-preview", {state:"gone"});
  await app.waitFor("retry-preview", {state:"gone"});
});

// A response in progress is distinct from a decoded placeholder. Keep the
// number fixed while the ring rotates and discard it when the selection changes.
for (const [bytes, label] of [[[1200,4800], "25%"], [[32768,0], "32K"]] as const) {
  test("shows measured preview bytes (" + label + ") and never shows a resolution badge over the viewer", async () => {
    const ids = ["a","b","c"].map(n => "spotlight-" + n.repeat(64));
    const rows = ids.map((id,i) => ({id,date:"2026-04-0"+(4-i),width:3840,height:2160,
      headline:"Picture "+i,description:"",thumbnail:"",preview:""}));
    const ready = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36" fill="green"/></svg>');
    const slow = "https://www.bing.com/in-flight.jpg";
    const app=await open("./App.tsx", {platform:"windows", width:1160, height:780, clock:{}, reducedMotion:true,
      network:{[slow]:{open:true}},
      modules:{"wallpaper-native":{
        "Library.source":"", "Library.catalog":JSON.stringify(rows), "Library.favorites":"[]",
        "Library.spotlightPoster":ready, "Library.spotlightThumbnail":()=>ready,
        "Library.spotlightPreview":(id:string)=>id===ids[1]?slow:id===ids[2]?"":ready,
        "Library.spotlightPreviewProgress":bytes,
      }}});
    await app.waitFor("collection-spotlight");
    await app.press("collection-spotlight");
    await app.waitFor("photo-"+ids[1]);
    await app.press("photo-"+ids[1]);
    await app.waitFor("preview-loading-value");
    expect(app.texts().includes(label)).toBe(true);
    const ring=app.layout("preview-loading")!, number=app.layout("preview-loading-value")!;
    expect(Math.abs(ring.x + ring.width/2 - number.x - number.width/2)).toBeLessThan(1.5);
    expect(Math.abs(ring.y + ring.height/2 - number.y - number.height/2)).toBeLessThan(1.5);
    await app.clock!.runFor(920);
    expect(app.texts().includes(label)).toBe(true);
    await app.keyboard.press("right");
    await app.failImages(slow);
    await app.waitFor("retry-preview");
    await app.hover("preview-image");
    await app.clock!.runFor(500);
    for(const id of ["preview-loading", "preview-loading-value", "preview-quality"]) {
      expect(!!app.layout(id)).toBe(false);
    }
    await app.press("close-preview");
    await app.waitFor("close-preview",{state:"gone"});
    await app.hover("photo-"+ids[1]);
    await app.waitFor("quality-"+ids[1]);
  });
}
