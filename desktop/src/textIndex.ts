import type { Photo } from "./contracts";

export const fold = (s: string) => s.normalize("NFKC").toLowerCase();
export function terms(text: string) {
  // A day or month may be entered as 20260102, 2026/1/2, 2026-01 or 2026年1月.
  return fold(text).replace(/(\d{4})[-./年](\d{1,2})(?:[-./月](\d{1,2})日?|月)?/g,
    (_, year: string, month: string, day?: string) =>
      year + month.padStart(2, "0") + (day ? day.padStart(2, "0") : ""))
    .trim().split(/\s+/).filter(Boolean);
}

type Item = Photo | string;
function fields(item: Item) {
  if (typeof item === "string") return fold(item + "\n" + item.replace(/(\d{4})[-_.](\d\d)[-_.](\d\d)/g, "$1$2$3"));
  return fold([item.date, item.date.replace(/-/g, ""), item.headline, item.description, item.credit].join("\n"));
}

// Compact character postings cover languages without word boundaries. Each bit
// represents one row. Verify the entire substring before returning a candidate,
// since bucket collisions, word order and repeated characters may give false hits.
export class TextIndex<T extends Item = Item> {
  private readonly lines: string[] = [];
  private readonly blocks: Uint32Array;
  private readonly stride: number;
  constructor(readonly items: readonly T[]) {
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
    const hits: T[] = [];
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
