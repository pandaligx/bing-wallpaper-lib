import { Library } from "wallpaper-native";
import { preferences } from "./preferences";

// Record clicks before the transfer starts. Only the short native desktop
// operation is ordered. Network, verification and saving stay concurrent.
const targets = new Map<string, object>();
let video: object | undefined;
let applying = Promise.resolve();

export function cancelPendingVideo() {
  video = undefined;
}

export function selectDesktop(monitor?: string, live = false) {
  const fallback = preferences()?.wallpaper_target;
  const display = monitor ?? (fallback?.type === "monitor" ? fallback.monitor_id : undefined);
  const screen = display ?? "";
  const token = {};
  if (screen) targets.delete(""); // A full-desktop change would also replace this display.
  else targets.clear();
  targets.set(screen, token);
  if (live) video = token; // There is one video player for the desktop.
  const current = () => targets.get(screen) === token && (!live || video === token);

  function run(action: (id?: string) => Promise<void>) {
    const operation = applying.then(async () => {
      if (!current()) return false;
      await action(display);
      return current();
    });
    // Each caller handles its own failure. The next choice must still run.
    applying = operation.then(() => {}, () => {});
    return operation;
  }
  const photo = (name: string, folder: string) => run(id =>
    id === undefined ? Library.applyLocal(name, folder) : Library.applyLocalToMonitor(name, id, folder));
  return { current, run, photo };
}
