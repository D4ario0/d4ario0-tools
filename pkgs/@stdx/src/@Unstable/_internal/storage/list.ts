import type { BlobListEntry, BlobListOptions, BlobListPage } from "../../Storage/BlobStorage.ts";

/**
 * One `BlobStorage.list` page over a full set of entries, in any order: filter by prefix, sort by
 * key, group by delimiter and resume after the cursor (the last key or prefix of the previous page).
 * For adapters without native listing.
 */
export function listPage(all: Iterable<BlobListEntry>, options: BlobListOptions = {}): BlobListPage {
  const { prefix = "", limit = 1000, cursor, delimiter } = options;
  const entries: Array<{ name: string; entry?: BlobListEntry }> = [];
  const sorted = [...all].filter(entry => entry.key.startsWith(prefix)).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const entry of sorted) {
    const at = delimiter ? entry.key.indexOf(delimiter, prefix.length) : -1;
    const name = at < 0 ? entry.key : entry.key.slice(0, at + delimiter!.length);
    if (cursor !== undefined && name <= cursor) continue;
    if (at < 0) entries.push({ name, entry });
    else if (entries.at(-1)?.name !== name) entries.push({ name });
  }
  const page = entries.slice(0, limit);
  return {
    objects: page.flatMap(({ entry }) => (entry ? [entry] : [])),
    ...(delimiter ? { prefixes: page.filter(({ entry }) => !entry).map(({ name }) => name) } : {}),
    ...(entries.length > limit ? { cursor: page.at(-1)!.name } : {}),
  };
}
