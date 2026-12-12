import { expect, open, test } from "nsh/test";

const date = "2026-01-02";
const first = "spotlight-" + "a".repeat(64);
const second = "spotlight-" + "b".repeat(64);
const catalogue = [
  { date, headline: "山间湖泊", description: "中国·西藏" },
  { date: "2024-11-03", headline: "山间小路", description: "法国" },
  { date, id: first, headline: "山间日落", credit: "Jane Smith", description: "中国" },
  { date, id: second, headline: "Alpine Lake", credit: "Jane Smith", description: "Switzerland" },
].map(row => ({...row, preview: "", thumbnail: ""}));
const file = "2024-01-02_湖泊.jpg";
const modules = {"wallpaper-native": {
  "Library.catalog": JSON.stringify(catalogue), "Library.source": "", "Library.favorites": JSON.stringify([date, first]),
  "Library.localFiles": JSON.stringify({folder: "fixture", names: [file, "moon.jpg"]}),
  "Library.localImage": () => "", "Library.localDetails": () => "",
}};

test("searches locally by title, place, date and credit without conflating same-day photos", async () => {
  const app = await open("./App.tsx", {platform:"windows", width:1160, height:780, reducedMotion:true, modules});
  await app.waitFor("toolbar-fps");
  await app.waitFor("photo-" + date);
  const fps = app.layout("toolbar-fps")!;
  expect(app.layout("toolbar-search")!.x >= fps.x + fps.width - 1).toBe(true);
  await app.press("toolbar-search");
  await app.waitFor("search-input");
  await app.type("search-input", "山间 中国 2026年1月2日");
  await app.waitFor("latest-photo", {state:"gone"});
  await app.waitFor("photo-2024-11-03", {state:"gone"});
  await app.waitFor("photo-" + date);
  await app.press("search-both");
  await app.waitFor("photo-" + first);
  await app.waitFor("photo-" + second, {state:"gone"});
  await app.press("search-clear");
  await app.type("search-input", "JANE 202601");
  await app.waitFor("photo-" + second);
  await app.waitUntil(() => app.texts().includes("Jane Smith"));
  await app.waitFor("photo-" + first);
  await app.waitFor("photo-" + date, {state:"gone"});
  await app.press("photo-" + first);
  await app.waitFor("close-preview");
  await app.keyboard.press("escape");
  await app.waitFor("close-preview", {state:"gone"});
  await app.waitFor("search-input");
  await app.keyboard.press("escape");
  await app.waitFor("search-input", {state:"gone"});
  await app.waitFor("latest-photo");
});

test("keeps a compact search box and confines local selection to matching files", async () => {
  const app = await open("./App.tsx", {platform:"windows",width:560,height:500,reducedMotion:true, modules});
  await app.waitFor("nav-local");
  await app.press("nav-local");
  await app.waitFor("select-moon.jpg");
  await app.keyboard.press("ctrl+f");
  await app.waitFor("search-input");
  expect(app.layout("search-input")!.width).toBeGreaterThan(110);
  await app.type("search-input", "2024/1/2 湖");
  await app.waitFor("select-moon.jpg",{state:"gone"});
  await app.waitFor("select-" + file);
  await app.press("select-all-local");
  expect(app.accessibility("delete-selected")?.name.endsWith("· 1")).toBe(true);
  await app.press("delete-selected");
  await app.waitFor("cancel-delete");
  await app.press("cancel-delete");
  await app.press("search-clear");
  await app.waitFor("select-moon.jpg");
  await app.type("search-input","不存在的照片");
  await app.waitFor("search-empty");
  expect(app.accessibility("delete-selected")?.name.endsWith("· 0")).toBe(true);
  await app.waitFor("select-" + file,{state:"gone"});
  await app.press("nav-favorites");
  await app.waitFor("search-input",{state:"gone"});
  await app.waitFor("photo-" + first);
  await app.press("toolbar-search");
  await app.type("search-input","jane");
  await app.waitFor("photo-" + date,{state:"gone"});
  await app.waitFor("photo-" + first);
  await app.waitFor("photo-" + second, {state:"gone"});
});

test("returns to the previous gallery position after searching across more than 32 rows", async () => {
  const many = Array.from({length:400}, (_, i) => ({
    date: new Date(Date.UTC(2026,11,1-i)).toISOString().slice(0,10),
    headline: "item " + i, description: i === 351 ? "needle" : "normal", thumbnail:"", preview:"",
  }));
  const app = await open("./App.tsx",{platform:"windows",width:1120,height:720,reducedMotion:true,
    modules:{"wallpaper-native":{"Library.source":"","Library.catalog":JSON.stringify(many)}}});
  await app.waitFor("latest-photo");
  await app.scroll("wallpaper-grid",1600);
  await app.waitFor("gallery-top");
  await app.press("toolbar-search");
  await app.type("search-input","needle");
  await app.waitFor("photo-" + many[351].date);
  await app.press("search-clear");
  await app.waitFor("gallery-top");
  await app.press("gallery-top");
  await app.waitFor("latest-photo");
});

test("finds a corrected archive day in the real offline catalog and handles no matches", async () => {
  const app = await open("./App.tsx", {platform:"windows",width:1160,height:780,reducedMotion:true,
    modules:{"wallpaper-native":{"Library.source":""}}});
  await app.waitFor("latest-photo");
  await app.press("toolbar-search");
  await app.waitFor("search-input");
  await app.type("search-input","２０２４/１/２６");
  await app.waitFor("photo-2024-01-26");
  await app.waitUntil(() => app.accessibility("search-count")?.name === "1");
  await app.press("search-both");
  await app.waitFor("photo-2024-01-26");
  await app.press("search-clear");
  await app.type("search-input","zzzz-not-found-123");
  await app.waitFor("search-empty");
  await app.keyboard.press("escape");
  await app.waitFor("latest-photo");
});
