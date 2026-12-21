/**
 * Split a path into segments, dropping empty and `.` segments. `..` pops a segment and never
 * climbs above the first one, so the result always stays under the root it is joined to.
 */
export function segments(path: string, separator: string | RegExp = "/"): string[] {
  const out: string[] = [];
  for (const part of path.split(separator)) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out;
}
