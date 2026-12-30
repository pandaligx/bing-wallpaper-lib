import { batch, signal } from "nsh";
import type { Job, Photo } from "./contracts";

export const taskGroups = ["All tasks", "Queued", "Pause", "Finished", "Failed"] as const;
export type TaskGroup = (typeof taskGroups)[number];

export function category(state: Job["state"]): Exclude<TaskGroup, "All tasks"> {
  if (state === "Waiting" || state === "Active") return "Queued";
  if (state === "Pause" || state === "Failed") return state;
  return "Finished";
}

const empty = () => ({ "All tasks": 0, Queued: 0, Pause: 0, Finished: 0, Failed: 0 });
const totals = () => ({ "All media": empty(), Images: empty(), Videos: empty() });
function count(summary: ReturnType<typeof totals>, job: Job, delta: number) {
  const media = job.photo.video ? summary.Videos : summary.Images;
  const group = category(job.state);
  media["All tasks"] += delta;
  summary["All media"]["All tasks"] += delta;
  media[group] += delta;
  summary["All media"][group] += delta;
}

// Only a structural change (restore, enqueue, bulk pause or removal) replaces
// the ordered keys. A single worker completion touches one job and two sets
// of counters. The List subscribes to keys, each mounted row to its lookup.
export function taskTable(keyOf: (photo: Photo) => string) {
  let records = new Map<string, Job>();
  const keys = signal<string[]>([]);
  const counts = signal(totals());
  const revision = signal(0);
  function get(key: string) {
    void revision();
    return records.get(key);
  }
  // A waiting job turning active, a retry detail or a saved path does not
  // change filter membership. Only read category counts for state filters.
  function matching(media: keyof ReturnType<typeof totals>, group: TaskGroup) {
    const all = keys();
    if (media === "All media" && group === "All tasks") return all;
    if (group !== "All tasks") void counts();
    return all.filter(key => {
      const job = records.get(key)!;
      return (media === "All media" || !!job.photo.video === (media === "Videos")) &&
        (group === "All tasks" || category(job.state) === group);
    });
  }
  function rows(subset?: readonly string[]) {
    void revision();
    if (!subset) return Array.from(records.values());
    const list: Job[] = [];
    for (const key of subset) {
      const job = records.get(key);
      if (job) list.push(job);
    }
    return list;
  }
  function replace(list: Job[]) {
    const next = new Map<string, Job>(), summary = totals();
    for (const job of list) {
      const key = keyOf(job.photo);
      if (next.has(key)) continue;
      next.set(key, job);
      count(summary, job, 1);
    }
    batch(() => {
      records = next;
      keys.set(Array.from(records.keys()));
      counts.set(summary);
      revision.update(v => v + 1);
    });
  }
  function patch(key: string, fields: Partial<Omit<Job, "photo">>) {
    const before = records.get(key);
    if (!before) return false;
    const after = { ...before, ...fields };
    batch(() => {
      records.set(key, after);
      if (category(before.state) !== category(after.state)) {
        counts.update(old => {
          const summary = { "All media": { ...old["All media"] }, Images: { ...old.Images }, Videos: { ...old.Videos } };
          count(summary, before, -1);
          count(summary, after, 1);
          return summary;
        });
      }
      revision.update(v => v + 1);
    });
    return true;
  }
  return { keys, counts, rows, get, matching, replace, patch };
}
