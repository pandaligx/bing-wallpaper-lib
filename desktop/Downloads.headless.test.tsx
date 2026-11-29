import { expect, open, test } from "nsh/test";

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
  await app.press("confirm-remove-tasks");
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
  const photos = Array.from({length: 2400}, (_, i) => ({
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
  await app.waitUntil(() => app.accessibility("clear-task-view")?.name?.includes("2399") === true);
  await app.press("clear-task-view");
  await app.press("confirm-remove-tasks");
  await app.waitUntil(() => remaining === 1);
  await app.press("filter-Finished");
  await app.waitFor("remove-" + photos[0].date);
});
