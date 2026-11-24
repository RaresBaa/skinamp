// Playlist orders (old index for each new place), for sk.playlist.reorder.

/** The order that moves the `sel` rows by `d` places (the others keep their order around them). */
export function moveBlock(n: number, sel: Set<number>, d: number): number[] {
  const out: (number | undefined)[] = new Array(n);
  for (const i of sel) out[i + d] = i;
  const rest = [...Array(n).keys()].filter((i) => !sel.has(i));
  let k = 0;
  for (let p = 0; p < n; p++) if (out[p] === undefined) out[p] = rest[k++];
  return out as number[];
}
