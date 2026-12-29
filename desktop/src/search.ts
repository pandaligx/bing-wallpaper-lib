import { TextIndex, fold, terms } from "./textIndex";
import { computed, effect, linkedSignal, signal } from "nsh";
import { catalog, entries, localFiles, page, videoPage, type Photo } from "./library";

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

const keywords = computed(() => terms(query()));
export function matchedCaption(photo: Photo) {
  const choices = [photo.headline, photo.description, photo.credit];
  return choices.find(field => field && keywords().some(term => fold(field).includes(term)))
    || photo.headline || photo.description || photo.date;
}

const snapshot = computed(() => {
  if (!searchOpen() || videoPage()) return null;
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
    const next = new TextIndex<Photo|string>(items);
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
    const timer = setTimeout(() => committed.set(value), videoPage() ? 230 : 75);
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
