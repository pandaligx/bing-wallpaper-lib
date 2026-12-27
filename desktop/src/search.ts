import { computed, effect, linkedSignal, signal } from "nsh";
import { catalog, entries, localFiles, page, type Photo } from "./library";

export const searchOpen = signal(false);
export const searchDraft = signal("");
export const bothGalleries = signal(false);
const committed = linkedSignal<string>(() => { void searchOpen(); return ""; });
export const query = computed(() => searchDraft().trim() ? committed() : "");
export const searching = () => query() !== "";
export const searchBoth = () => page() === "home" && bothGalleries();
export const searchSection = () => searching() && searchBoth() ? "both/" + query() : query();

export function clearSearch() {
  searchDraft.set("");
  committed.set("");
}

export function closeSearch() {
  clearSearch();
  searchOpen.set(false);
  bothGalleries.set(false);
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase();
function terms(text: string) {
  // A day or month may be entered as 20260102, 2026/1/2, 2026-01 or 2026年1月.
  return fold(text).replace(/(\d{4})[-./年](\d{1,2})(?:[-./月](\d{1,2})日?|月)?/g,
    (_, year: string, month: string, day?: string) =>
      year + month.padStart(2, "0") + (day ? day.padStart(2, "0") : ""))
    .trim().split(/\s+/).filter(Boolean);
}

const keywords = computed(() => terms(query()));
export function matchedCaption(photo: Photo) {
  const choices = [photo.headline, photo.description, photo.credit];
  return choices.find(field => field && keywords().some(term => fold(field).includes(term)))
    || photo.headline || photo.description || photo.date;
}

type Item = Photo | string;
function fields(item: Item) {
  if (typeof item === "string") return fold(item + "\n" + item.replace(/(\d{4})[-_.](\d\d)[-_.](\d\d)/g, "$1$2$3"));
  return fold([item.date, item.date.replace(/-/g, ""), item.headline, item.description, item.credit].join("\n"));
}

// Compact character postings cover languages without word boundaries. Each bit
// represents one row. Verify the entire substring before returning a candidate,
// since bucket collisions, word order and repeated characters may give false hits.
class TextIndex {
  private readonly lines: string[] = [];
  private readonly blocks: Uint32Array;
  private readonly stride: number;
  constructor(readonly items: readonly Item[]) {
    this.stride = Math.ceil(items.length / 32);
    this.blocks = new Uint32Array(1024 * this.stride);
  }
  private slot(code: number) { return ((code ^ (code >>> 10)) & 1023) * this.stride; }
  buildSlice() {
    const start = Date.now();
    for (let i = this.lines.length; i < this.items.length; i++) {
      const line = fields(this.items[i]);
      this.lines.push(line);
      for (let j = 0; j < line.length; j++)
        this.blocks[this.slot(line.charCodeAt(j)) + (i >>> 5)] |= 1 << (i & 31);
      if ((i & 31) === 31 && Date.now() - start >= 3) return false;
    }
    return true;
  }
  find(text: string) {
    const words = terms(text);
    const slots = new Set<number>();
    for (const word of words)
      for (let j = 0; j < word.length; j++) slots.add(this.slot(word.charCodeAt(j)));
    const hits: Item[] = [];
    for (let block = 0; block < this.stride; block++) {
      let mask = -1;
      for (const offset of slots) {
        mask &= this.blocks[offset + block];
        if (!mask) break;
      }
      while (mask) {
        const i = block * 32 + 31 - Math.clz32(mask & -mask);
        if (i < this.items.length && words.every(word => this.lines[i].includes(word))) hits.push(this.items[i]);
        mask &= mask - 1;
      }
    }
    return hits;
  }
}

const snapshot = computed(() => {
  if (!searchOpen() || page() === "motion") return null;
  if (page() === "local") return localFiles();
  return searchBoth() ? [...catalog()].sort((a, b) => b.date.localeCompare(a.date)) : entries();
});
const index = linkedSignal<TextIndex | null>(() => { void snapshot(); return null; });
export function watchSearch() {
  // Construct only while open. Typing does not restart the build. An archive
  // refresh, folder rescan or navigation cancels work on the obsolete snapshot.
  effect(() => {
    const items = snapshot();
    if (!items) return;
    const next = new TextIndex(items);
    const build = () => {
      if (next.buildSlice()) index.set(next);
      else timer = setTimeout(build, 0);
    };
    let timer = setTimeout(build, 0);
    return () => clearTimeout(timer);
  });
  effect(() => {
    const value = searchDraft().trim();
    if (!value) return;
    const timer = setTimeout(() => committed.set(value), page() === "motion" ? 230 : 75);
    return () => clearTimeout(timer);
  });
}
const matches = computed(() => {
  if (!searching()) return null;
  const current = index();
  return current && current.items === snapshot() ? current.find(query()) : [];
});
export const searchBusy = () => searching() && index()?.items !== snapshot();
export const galleryResults = computed(() => page() === "local" ? [] : (matches() as Photo[] | null) ?? entries());
export const fileResults = computed(() => page() !== "local" ? [] : (matches() as string[] | null) ?? localFiles());
export const matchCount = () => matches()?.length ?? 0;
