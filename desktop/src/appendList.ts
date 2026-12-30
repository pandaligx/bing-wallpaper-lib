import type { ReadonlyListSource } from "nsh";

// A filtered result or refresh starts a new series. Within one series storage
// only grows at the tail. Captured lengths make earlier views immutable even
// when NSH skips a render between two network responses.
export interface AppendList<T> extends ReadonlyListSource<T> {
  indexOf(key: string): number;
  append(page: readonly T[]): AppendList<T>;
}

export function appendList<T>(keyOf: (value: T) => string): AppendList<T> {
  const values: T[] = [];
  const positions = new Map<string, number>();
  const series = {};
  function snapshot(): AppendList<T> & { series: object } {
    const length = values.length;
    const list: AppendList<T> & { series: object } = {
      series,
      length,
      at: index => values[index],
      indexOf(key) {
        const index = positions.get(key);
        return index !== undefined && index < length ? index : -1;
      },
      spliceFrom(previous) {
        if ("series" in previous && previous.series === series && previous.length < length) {
          return [previous.length, 0, length - previous.length];
        }
        return undefined;
      },
      append(page) {
        // A restored older snapshot must never inherit a later page.
        if (length !== values.length) return appendList(keyOf).append(values.slice(0, length)).append(page);
        for (const value of page) {
          const key = keyOf(value);
          if (positions.has(key)) continue;
          positions.set(key, values.length);
          values.push(value);
        }
        return length === values.length ? list : snapshot();
      },
    };
    return list;
  }
  return snapshot();
}
