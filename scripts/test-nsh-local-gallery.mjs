// Run only with the fresh profile created by run-nsh-native-check.mjs.
await app.setViewport(1160, 780);
await app.waitFor("latest-photo", {timeout: 30000});
const date = "2026-10-12";
for (const mode of ["card", "preview", "batch"]) {
  await app.press("nav-favorites");
  await app.waitFor("card-download-" + date);
  await app.press("card-download-" + date);
  await app.press("nav-local");
  const filename = () => app.texts().find(s => s.startsWith(date + "_") && s.endsWith(".uhd.jpg"));
  await app.waitUntil(() => !!filename(), {timeout: 60000});
  const name = filename();
  if (mode === "card") {
    await app.press("delete-local-" + name);
  } else if (mode === "preview") {
    await app.press("label:Preview " + name);
    await app.waitFor("local-full-" + name, {timeout:15000});
    await app.waitUntil(() => app.accessibility("local-full-" + name)?.busy === false, {timeout:15000});
    await app.press("delete-local-preview");
  } else {
    await app.press("select-all-local");
    await app.press("delete-selected");
    await app.waitFor("role:alertdialog[Delete selected (29)?]");
  }
  await app.press("confirm-delete");
  await app.waitFor("delete-local-" + name, {state:"gone"});
  await app.waitFor("close-local", {state:"gone"});
  await app.waitFor(mode === "batch" ? "Delete · 29" : "Delete · 1");
  await app.press("scan-local");
  if (mode === "batch") await app.waitFor("No downloaded wallpapers yet");
}
await app.wait(900); // Let any previously queued thumbnail retries run.
await capture("gallery-after-deletion.png");
