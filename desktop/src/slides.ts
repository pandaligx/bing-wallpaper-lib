/** A two-week window can contain many different photos for one date. */
export function recentSlides<T extends {date:string}>(recent:T[]):T[] {
  if (!recent.length) return recent;
  const firstDay = new Date(recent[0].date + "T00:00:00Z");
  firstDay.setUTCDate(firstDay.getUTCDate() - 13);
  const cutoff = firstDay.toISOString().slice(0, 10);
  // The catalog is newest first. One Spotlight day can contain over 100
  // distinct photos. Bound the carousel by calendar days, not photo count.
  let end = 1;
  while (end < recent.length && recent[end].date >= cutoff) end++;
  return recent.slice(0, end);
}
