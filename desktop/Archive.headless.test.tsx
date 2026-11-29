import { expect, open, test } from "nsh/test";

test("starts on the newest date and wraps within its two calendar weeks", async () => {
  // Cross a month and leave a gap. March 18 is exactly fourteen days before the latest photo.
  const dates = ["2026-04-01", "2026-03-31", "2026-03-22", "2026-03-19", "2026-03-18"];
  const items = dates.map((date) => ({ date, headline: "A photo", description: "", thumbnail: "", preview: "" }));
  const app = await open("./App.tsx", {
    platform: "windows", width: 1160, height: 780,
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
        "Library.beginDownload": null,
        "Library.finishDownload": null,
        "Library.downloadHistory": "[]",
        "Library.saveDownloadHistory": null,
        "Library.favorite": JSON.stringify([photos[1].date]),
        "Library.download": (date: string, apply: boolean) => {
          transfers.push([date, apply]);
          return JSON.stringify({ path: date + ".jpg", reused: false });
        },
        "Library.localFiles": JSON.stringify([file, longName]),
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
  await app.waitUntil(() => transfers.length === 2);
  expect(transfers).toEqual([
    [date, false],
    [photos[0].date, true],
  ]);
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
  await app.press("delete-local-" + file);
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
  await app.waitFor("sidebar", { state: "gone" });
  await app.press("navigation");
  await app.waitFor("sidebar");
  await app.setViewport(620, 640);
  expect(app.texts().filter((t) => t.startsWith("Fixture ")).length).toBeLessThan(250);
  expect(app.texts().filter((t) => t.startsWith("Fixture ")).length).toBeGreaterThan(0);
});
