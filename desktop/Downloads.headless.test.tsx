import { expect, open, test } from "nsh/test";

test("a transient history read failure must not let a new save discard the old tasks", async () => {
  const latest = "2026-11-08", older = "2026-11-07";
  const photos = [latest,older].map(date=>({date,headline:date,description:"",thumbnail:"",preview:""}));
  const writes: string[][] = [];
  let reads = 0;
  const app = await open("./App.tsx",{width:1024,height:720,locale:"en-US",clock:{},modules:{
    "wallpaper-native":{
      "Library.source":"", "Library.catalog":JSON.stringify(photos), "Library.logError":null,
      "Library.downloadHistory":()=>{
        if (++reads === 1) throw Error("history temporarily locked");
        return JSON.stringify([{date:older,state:"Done",path:"fixture/old.jpg",apply:false}]);
      },
      "Library.beginDownload":null, "Library.finishDownload":null,
      "Library.saveDownloadHistory":(value:string)=>{writes.push(JSON.parse(value).map((r:{date:string})=>r.date));},
      "Library.download":JSON.stringify({path:"fixture/latest.jpg",reused:false}),
    },
  }});
  await app.waitFor("card-download-"+latest);
  await app.waitUntil(()=>reads===1);
  await app.clock!.runFor(200);
  await app.press("card-download-"+latest);
  await app.press("nav-downloads");
  await app.waitFor("details-"+latest);
  await app.clock!.runFor(1000);
  await app.waitUntil(()=>writes.length>0,{timeout:2500});
  expect(writes[0].join(",")).toBe([latest,older].join(","));
  expect(reads).toBe(2);
  await app.waitFor("details-"+older);
});

test("persistent history read errors never overwrite a queue on disk", async () => {
  const date = "2026-11-08";
  let attempts = 0, saves = 0;
  const app = await open("./App.tsx",{width:1024,height:720,locale:"en-US",clock:{},modules:{
    "wallpaper-native":{
      "Library.source":"", "Library.logError":null,
      "Library.catalog":JSON.stringify([{date,headline:date,description:"",thumbnail:"",preview:""}]),
      "Library.downloadHistory":()=>{attempts++; throw Error("history locked");},
      "Library.beginDownload":null, "Library.finishDownload":null,
      "Library.saveDownloadHistory":()=>{saves++;},
      "Library.download":JSON.stringify({path:"fixture/download.jpg",reused:false}),
    },
  }});
  await app.waitFor("card-download-"+date);
  await app.waitUntil(()=>attempts===1);
  await app.press("card-download-"+date);
  await app.press("nav-downloads");
  await app.waitFor("details-"+date);
  await app.clock!.runFor(1500);
  expect(attempts >= 2).toBe(true);
  expect(saves).toBe(0);
});

test("the first fast download waits for persisted history before rewriting it", async () => {
  const latest = "2026-11-08", older = "2026-11-07";
  const photos = [latest,older].map(date=>({date,headline:date,description:"",thumbnail:"",preview:""}));
  const writes: string[][] = [];
  let release!: (value:string)=>void;
  const read = new Promise<string>(resolve=>{release=resolve;});
  const app = await open("./App.tsx",{width:1024,height:720,locale:"en-US",clock:{},modules:{
    "wallpaper-native":{
      "Library.source":"", "Library.catalog":JSON.stringify(photos),
      "Library.downloadHistory":()=>read, "Library.beginDownload":null, "Library.finishDownload":null,
      "Library.saveDownloadHistory":(value:string)=>{writes.push(JSON.parse(value).map((r:{date:string})=>r.date));},
      "Library.download":JSON.stringify({path:"fixture/latest.jpg",reused:false}),
    },
  }});
  await app.waitFor("card-download-"+latest);
  await app.press("card-download-"+latest);
  await app.press("nav-downloads");
  await app.waitFor("details-"+latest);
  await app.clock!.runFor(900);
  release(JSON.stringify([{date:older,state:"Done",path:"fixture/old.jpg",apply:false}]));
  await app.waitFor("details-"+older);
  await app.clock!.runFor(900);
  await app.waitUntil(()=>writes.length>0,{timeout:2500});
  expect(writes.every(batch=>batch.join(",")===[latest,older].join(","))).toBe(true);
});

test("a damaged download record cannot hide the good rows that follow it", async () => {
  const dates = ["2026-11-08","2026-11-07","2026-11-06"];
  const photos = dates.map(date => ({date, headline:date, description:"", thumbnail:"", preview:""}));
  const rows = [
    { date:dates[0], state:"Done", path:"fixture/saved.jpg" },
    null, {date:dates[1], state:"Unknown"}, {date:dates[2], state:"Active", apply:false},
    {date:dates[2], state:"Done", path:"fixture/stale.jpg"},
  ];
  const app = await open("./App.tsx", {width:1024,height:720,locale:"en-US",modules: {
    "wallpaper-native": {
      "Library.source":"", "Library.catalog":JSON.stringify(photos),
      "Library.downloadHistory":JSON.stringify(rows), "Library.logError":null,
    },
  }});
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  await app.waitFor("details-"+dates[0],{timeout:2500});
  await app.waitFor("retry-"+dates[2]);
  expect(app.accessibility("filter-Finished")?.name).toBe("Finished · 1");
  expect(app.accessibility("filter-Pause")?.name?.endsWith(" · 1")).toBe(true);
  expect(!!app.layout("remove-"+dates[1])).toBe(false);
});

test("finishing the last of 29 monthly downloads clears its last progress sample", async () => {
  const photos = Array.from({ length: 29 }, (_, i) => ({
    date: "2026-11-" + String(29 - i).padStart(2, "0"),
    headline: "Photo " + i, description: "", thumbnail: "", preview: "",
  }));
  const last = photos[28].date;
  const app = await open("./App.tsx", {
    width: 1050, height: 740, locale: "en-US",
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.downloadHistory": "[]",
      "Library.catalog": JSON.stringify(photos),
      "Library.beginDownload": null, "Library.finishDownload": null, "Library.saveDownloadHistory": null,
      "Library.progress": JSON.stringify([{ id: "last", date: last, state: "active", received: 512, total: 1024, speed: 512 }]),
      "Library.download": (date: string) => JSON.stringify({ path: "fixture/" + date + ".jpg", reused: date !== last }),
    } },
  });
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  await app.press("batch-month");
  await app.press("start-batch");
  await app.waitUntil(() => app.accessibility("filter-Finished")?.name === "Finished · 29");
  expect(app.accessibility("filter-Queued")?.name).toBe("Queued · 0");
  await app.scroll("task-list", 2500);
  await app.waitFor("details-" + last);
  await app.waitFor("label:Download progress", { state: "gone", timeout: 1200 });
});

test("tray pauses UI polling without pausing the fifth transfer or losing the last completion", async () => {
  const photos = Array.from({length: 6}, (_, i) => ({
    date:"2026-11-0"+(6-i), headline:"Test "+i, description:"", thumbnail:"", preview:"",
  }));
  let resume!: () => void, start = 0, hidden = false, hiddenPolls = 0;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const writes: string[][] = [];
  const app = await open("./App.tsx", {width:1080,height:760,locale:"en-US",platform:"windows",clock:{},
    modules:{"wallpaper-native":{
      "Library.trayAvailable":true, "Library.source":"", "Library.catalog":JSON.stringify(photos),
      "Library.preferences":JSON.stringify({background_resident_enabled:true, auto_update_enabled:false}),
      "Library.downloadHistory":"[]","Library.beginDownload":null,"Library.finishDownload":null,
      "Library.progress":()=>{ if (hidden) hiddenPolls++; return "[]"; },
      "Library.saveDownloadHistory":(raw:string)=>{writes.push(JSON.parse(raw).map((r:{state:string})=>r.state));},
      "Library.download":async(date:string)=>{
        start++;
        await gate;
        return JSON.stringify({path:"fixture/"+date+".jpg",reused:false});
      },
    }},
  });
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  await app.press("batch-month");
  await app.press("start-batch");
  await app.waitUntil(()=>start===4);
  await app.window("main").pressClose();
  await app.waitUntil(()=>app.window("main").state()?.visible===false);
  hidden=true;
  await app.clock!.runFor(2000);
  expect(hiddenPolls).toBe(0);
  resume();
  await app.waitUntil(()=>start===6);
  await app.clock!.runFor(850);
  expect(writes[writes.length-1]).toEqual(photos.map(()=>"Done"));
  hidden=false;
  await app.reopen();
  await app.waitUntil(()=>app.accessibility("filter-Finished")?.name==="Finished · 6");
  expect(app.accessibility("filter-Queued")?.name).toBe("Queued · 0");
});

test("downloads each distinct Spotlight image from the same day exactly once", async () => {
  const date = "2026-12-11";
  const ids = ["a", "b", "c"].map(letter => "spotlight-" + letter.repeat(64));
  const item = { date, description: "", preview: "", thumbnail: "", headline: "Same name" };
  const pictures = [item, ...ids.map(id => ({ ...item, id, width: 3840, height: 2160 }))];
  const calls: string[] = [];
  const app = await open("./App.tsx", {
    width: 1050, height: 740, locale: "en-US",
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.downloadHistory": "[]",
      "Library.favorites": JSON.stringify(ids.slice(1)),
      "Library.catalog": JSON.stringify(pictures),
      "Library.spotlightPoster": "", "Library.spotlightThumbnail": () => "",
      "Library.beginDownload": null, "Library.finishDownload": null,
      "Library.progress": "[]", "Library.saveDownloadHistory": null,
      "Library.download": (key: string) => {
        calls.push(key);
        return JSON.stringify({ path: "fixture/" + key + ".jpg", reused: false });
      },
    } },
  });
  await app.waitFor("latest-photo");
  await app.press("collection-spotlight");
  await app.waitFor("photo-" + ids[0]);
  await app.press("nav-downloads");
  await app.press("batch-month");
  await app.press("start-batch");
  await app.waitUntil(() => app.accessibility("filter-Finished")?.name === "Finished · 3");
  expect(calls.slice().sort()).toEqual(ids);
  expect(app.accessibility("filter-Queued")?.name).toBe("Queued · 0");
  for (const id of ids) await app.waitFor("details-" + id);
});

test("every day of a six-row month takes a pointer selection in a short download window", async () => {
  const today = new Date();
  const end = new Date(Date.UTC(today.getFullYear(), today.getMonth() + 1, 0));
  const first = new Date(Date.UTC(today.getFullYear(), today.getMonth(), 1));
  let monthsBack = 0;
  while (first.getUTCDay() + new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate() <= 35) {
    first.setUTCMonth(first.getUTCMonth() - 1);
    monthsBack++;
  }
  const items = [];
  for (let time = end.getTime(); time >= first.getTime(); time -= 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    items.push({ date, headline: date, description: "", thumbnail: "", preview: "" });
  }
  const app = await open("./App.tsx", {platform:"windows",width:624,height:296, reducedMotion:true,
    modules: {"wallpaper-native": {"Library.catalog":JSON.stringify(items),"Library.source":""}}});
  await app.waitFor("nav-downloads");
  await app.press("nav-downloads");
  await app.press("range-picker");
  for (let i=0; i<monthsBack; i++) await app.press("label:Previous page");
  expect(app.texts()).toContain("Sun");
  const month = first.toISOString().slice(0,7);
  const days = items.filter((photo) => photo.date.startsWith(month)).reverse();
  for (const {date} of days) {
    const button = "label:" + date;
    await app.press(button);
    expect(app.accessibility(button)?.selected).toBe(true);
    await app.press(button);
    await app.waitFor("close-range",{state:"gone"});
    expect(app.texts()).toContain(date + " — " + date);
    expect(app.accessibility("start-batch")?.name).toBe("Start download · 1");
    await app.press("range-picker");
  }
  const beforeArchive = new Date(first.getTime() - 86400000).toISOString().slice(0,10);
  expect(app.accessibility("label:" + beforeArchive)?.disabled).toBe(true);
  await app.keyboard.press("escape");
  await app.waitFor("close-range",{state:"gone"});
}, 60000);

test("keeps the Bing and Spotlight download ranges separate, including same-day photos", async () => {
  const now = new Date();
  const ym = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const make = (day: string, id?: string) => ({
    date: ym + "-" + day, id, headline: id || day, description: "", thumbnail: "", preview: "",
  });
  const app = await open("./App.tsx", {
    platform: "windows", width: 1120, height: 680, reducedMotion: true, locale: "en-US",
    modules: { "wallpaper-native": {
      "Library.catalog": JSON.stringify([make("15"), make("14"), make("12", "spotlight:a"), make("12", "spotlight:b")]),
      "Library.source": "", "Library.downloadHistory": "[]", "Library.spotlightPoster": "", "Library.spotlightThumbnail": "",
    } },
  });
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  expect(app.texts("download-scope")).toContain("Download scope · Bing wallpapers");
  await app.press("range-picker");
  await app.press("label:" + ym + "-14");
  await app.press("label:" + ym + "-15");
  expect(app.accessibility("start-batch")?.name).toBe("Start download · 2");
  await app.press("collection-spotlight");
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  expect(app.texts("download-scope")).toContain("Download scope · Spotlight wallpapers");
  expect(app.texts("range-picker")).toContain("Select a date range");
  await app.press("range-picker");
  expect(app.accessibility("label:" + ym + "-14")?.disabled).toBe(true);
  await app.press("label:" + ym + "-12");
  await app.press("label:" + ym + "-12");
  expect(app.accessibility("start-batch")?.name).toBe("Start download · 2");
  await app.press("collection-bing");
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  expect(app.texts("range-picker")).toContain(ym + "-14 — " + ym + "-15");
});

test("batches by month, favorite, history and inclusive calendar range and retries a failed date", async () => {
  const now = new Date();
  const currentMonth = now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0");
  const previous = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 0)).toISOString().slice(0, 10);
  const dates = [currentMonth + "-13", currentMonth + "-12", previous];
  const archive = dates.map((date) => ({
    date,
    headline: date,
    description: "",
    thumbnail: "",
    preview: "",
  }));
  const calls: string[] = [];
  let fail = true;
  const app = await open("./App.tsx", {
    width: 1050,
    height: 720,
    modules: {
      "wallpaper-native": {
        "Library.catalog": JSON.stringify(archive),
        "Library.source": "",
        "Library.favorites": JSON.stringify([dates[2]]),
        "Library.downloadHistory": "[]",
        "Library.beginDownload": null,
        "Library.finishDownload": null,
        "Library.logError": null,
        "Library.saveDownloadHistory": null,
        "Library.download": (date: string) => {
          calls.push(date);
          if (date === dates[0] && fail) {
            fail = false;
            throw Error("test connection closed");
          }
          return JSON.stringify({ reused: date === dates[1], path: "fixture/" + date + ".jpg" });
        },
      },
    },
  });
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  await app.press("batch-month");
  expect(calls).toEqual([]);
  expect(app.accessibility("batch-month")?.selected).toBe(true);
  expect(app.accessibility("start-batch")?.selected).toBe(false);
  await app.press("start-batch");
  await app.waitFor("retry-" + dates[0]);
  expect(app.texts().some((line) => line.includes("test connection closed"))).toBe(true);
  await app.press("dismiss-status");
  await app.waitFor("dismiss-status", { state: "gone" });
  expect(app.accessibility("retry-" + dates[0])?.name).toBe("Retry");
  expect(calls.slice().sort()).toEqual(dates.slice(0, 2).sort());
  await app.press("retry-" + dates[0]);
  await app.waitFor("details-" + dates[0]);
  await app.press("details-" + dates[0]);
  await app.waitFor("fixture/" + dates[0] + ".jpg");
  await app.press("batch-favorites");
  await app.press("start-batch");
  await app.waitFor("details-" + dates[2]);
  await app.press("details-" + dates[2]);
  await app.waitFor("fixture/" + dates[2] + ".jpg");
  expect(calls.filter((d) => d === dates[0]).length).toBe(2);
  expect(calls.filter((d) => d === dates[2]).length).toBe(1);
  await app.press("batch-all");
  await app.press("start-batch");
  await app.waitUntil(() => calls.length === 7);
  expect(calls.slice(-3).sort()).toEqual(dates.slice().sort());
  await app.press("range-picker");
  expect(app.accessibility("label:" + currentMonth + "-14")?.disabled).toBe(true);
  await app.press("label:" + dates[1]);
  await app.press("label:" + dates[0]);
  expect(calls.length).toBe(7);
  await app.press("start-batch");
  await app.waitUntil(() => calls.length === 9);
  expect(calls.slice(-2).sort()).toEqual(dates.slice(0, 2).sort());
  await app.waitFor("remove-" + dates[0]);
  await app.press("remove-batch");
  await app.waitFor("confirm-clear");
  await app.press("confirm-clear");
  await app.waitFor("remove-" + dates[0], { state: "gone" });
  await app.waitFor("remove-" + dates[2]);
});

test("restores interrupted transfers, cancels a paused task and retries it", async () => {
  const date = "2024-01-26";
  const stopped: string[] = [];
  const app = await open("./App.tsx", {
    width: 1000,
    height: 700,
    modules: {
      "wallpaper-native": {
        "Library.source": "",
        "Library.catalog": JSON.stringify([
          { date, headline: "Hawk owl", description: "", thumbnail: "", preview: "" },
        ]),
        "Library.downloadHistory": JSON.stringify([{ date, state: "Active", apply: false }]),
        "Library.saveDownloadHistory": null,
        "Library.stopDownload": (id: string, cancel: boolean) => {
          if (cancel) stopped.push(id);
        },
        "Library.beginDownload": null,
        "Library.finishDownload": null,
        "Library.download": JSON.stringify({ path: "fixture/completed.jpg", reused: false }),
      },
    },
  });
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  await app.waitFor("cancel-" + date);
  expect(app.accessibility("retry-" + date)?.name).toBe("Resume");
  await app.press("cancel-" + date);
  await app.waitFor("cancel-" + date, { state: "gone" });
  expect(stopped).toEqual([date]);
  expect(app.accessibility("retry-" + date)?.name).toBe("Retry");
  await app.press("retry-" + date);
  await app.waitFor("details-" + date);
  await app.press("details-" + date);
  await app.waitFor("fixture/completed.jpg");
  await app.press("remove-" + date);
  await app.waitFor("details-" + date, { state: "gone" });
});

test("clears thousands of paused records in one confirmation and retains finished tasks", async () => {
  const photos = Array.from({length: 10000}, (_, i) => ({
    date: new Date(Date.UTC(2026, 10, 28 - i)).toISOString().slice(0, 10),
    headline: "Photo " + i, thumbnail: "", preview: "", description: "",
  }));
  const jobs = photos.map((p, i) => ({date: p.date, apply: false, state: i ? "Pause" : "Done"}));
  let remaining = jobs.length;
  const app = await open("./App.tsx", { platform: "windows", width: 1100, height: 760, modules: {
    "wallpaper-native": {"Library.source": "", "Library.catalog": JSON.stringify(photos),
      "Library.downloadHistory": JSON.stringify(jobs),
      "Library.saveDownloadHistory": (rows: string) => { remaining = JSON.parse(rows).length; }},
  }});
  await app.waitFor("latest-photo");
  await app.press("nav-downloads");
  await app.press("filter-Pause");
  await app.waitUntil(() => app.accessibility("clear-task-view")?.name?.includes("9999") === true);
  await app.press("clear-task-view");
  await app.waitFor("clear-records-prompt");
  expect(app.accessibility("clear-records-prompt")?.name).toBe("Clear list · 9999");
  await app.waitFor("Keep downloaded files");
  await app.keyboard.press("escape");
  await app.waitFor("clear-records-prompt", { state: "gone" });
  expect(remaining).toBe(10000);
  await app.press("clear-task-view");
  await app.press("cancel-clear");
  await app.waitFor("clear-records-prompt", { state: "gone" });
  expect(remaining).toBe(10000);
  await app.press("clear-task-view");
  await app.press("confirm-clear");
  await app.waitUntil(() => remaining === 1);
  await app.press("filter-Finished");
  await app.waitFor("remove-" + photos[0].date);
  await app.keyboard.press("right");
  await app.waitUntil(() => app.accessibility("filter-Failed")?.checked === "true");
  await app.keyboard.press("left");
  await app.waitFor("remove-" + photos[0].date);
});

test("back to top stays reachable in the local library and queue after resizing", async () => {
  const photos = Array.from({ length: 108 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 11, 28 - i)).toISOString().slice(0, 10),
    headline: "Image " + i, description: "", thumbnail: "", preview: "",
  }));
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5WQAAAAASUVORK5CYII=";
  const names = photos.map(p => p.date + ".jpg");
  const app = await open("./App.tsx", {
    platform: "windows", locale: "en-US", width: 1152, height: 720, reducedMotion: true,
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.catalog": JSON.stringify(photos),
      "Library.downloadHistory": JSON.stringify(photos.map(({date}) => ({date, state:"Pause"}))),
      "Library.localFiles": JSON.stringify({ folder:"fixture", names }),
      "Library.localImage": () => png, "Library.localDetails": () => JSON.stringify({width:800,height:450,bytes:1500}),
      "Motion.inventory":JSON.stringify({ local:0, saved:0, directory:1234 }),
    }},
  });
  await app.waitFor("latest-photo");
  for (const [nav, grid, top, first] of [
    ["nav-local", "local-grid", "local-top", "label:Preview " + names[0]],
    ["nav-downloads", "task-list", "tasks-top", "batch-month"],
  ]) {
    await app.setViewport(1152, 720);
    await app.press(nav);
    await app.waitFor(first);
    for (const [width,height] of [[1152,720],[630,410],[420,320]]) {
      await app.setViewport(width,height);
      await app.scroll(grid, 1670);
      await app.waitFor(top);
      const b = app.layout(top)!;
      expect(b.x >= 0 && b.x+b.width <= width+1 && b.y >= 0 && b.y+b.height <= height+1).toBe(true);
      await app.press(top);
      await app.waitFor(top, {state:"gone"});
      await app.waitFor(first);
    }
  }
}, 90000);

test("a long save path is visible above the photo without moving it or covering Close", async () => {
  const path = "fixture/" + "wallpaper-gallery/".repeat(9) + "original.jpg";
  const app = await open("./App.tsx", {
    width: 628, height: 520, locale: "en-US", platform: "windows",
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.downloadHistory": "[]",
      "Library.catalog": JSON.stringify([{
        date: "2026-12-28", headline: "Fixture", description: "", thumbnail: "", preview: "",
      }]),
      "Library.beginDownload": null, "Library.finishDownload": null, "Library.saveDownloadHistory": null,
      "Library.download": () => JSON.stringify({ path, reused: false }),
    } },
  });
  await app.waitFor("latest-photo");
  await app.press("latest-photo");
  await app.waitFor("download-photo");
  const original = app.layout("preview-image")!;
  await app.press("download-photo");
  await app.waitFor("preview-notice");
  expect(!!app.layout("window-notice")).toBe(false);
  expect(app.texts("status").includes(path)).toBe(true);
  const notice = app.layout("glass-status")!, close = app.layout("close-preview")!;
  expect(notice.width > 100 && notice.x + notice.width <= close.x).toBe(true);
  const image = app.layout("preview-image")!;
  expect([image.x, image.y, image.width, image.height]).toEqual([original.x, original.y, original.width, original.height]);
  await app.press("close-preview");
  await app.waitFor("window-notice");
  await app.waitFor("preview-notice", { state: "gone" });
  const shown = app.layout("glass-status")!;
  if (shown.width < 140 || shown.height < 20 || shown.y < 0 || shown.x < 0 ||
      shown.x + shown.width > 629 || shown.y + shown.height > 521) {
    throw Error("Visible toast escaped the content area " + JSON.stringify(shown));
  }
  await app.press("dismiss-status");
  await app.waitFor("window-notice", { state: "gone" });
});

test("a success notice expires after its preview closes and does not capture Escape", async () => {
  const date = "2026-03-01";
  const app = await open("./App.tsx", {
    width: 840, height: 640, platform: "windows", clock: {}, reducedMotion: true,
    modules: { "wallpaper-native": {
      "Library.source": "", "Library.downloadHistory": "[]",
      "Library.catalog": JSON.stringify([{ date, headline:"Sea", description:"", thumbnail:"", preview:"" }]),
      "Library.beginDownload": null, "Library.finishDownload": null, "Library.saveDownloadHistory": null,
      "Library.download": () => JSON.stringify({ path: "photos/sea.jpg", reused: false }),
    } },
  });
  await app.waitFor("latest-photo");
  await app.press("latest-photo");
  await app.press("download-photo");
  await app.waitFor("preview-notice");
  await app.keyboard.press("escape");
  await app.waitFor("window-notice");
  await app.press("toolbar-search");
  await app.waitFor("search-input");
  await app.keyboard.press("escape");
  await app.waitFor("search-input", { state:"gone" });
  expect(!!app.layout("window-notice")).toBe(true);
  await app.clock!.runFor(4100);
  expect(!!app.layout("window-notice")).toBe(false);
});
