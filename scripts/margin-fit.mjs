// Reads ROW lines from `RUN=margin-fit` (stdin) and prints, for each round and seat, how the
// search's edge for a call compares with what the playouts gave, and where calling breaks even.
import { readFileSync } from "node:fs";

const rows = readFileSync(0, "utf8").split("\n").filter((l) => l.includes("ROW ")).map((l) => JSON.parse(l.slice(l.indexOf("ROW ") + 4)));
/** Weighted least squares of truth on search; returns the search edge where truth is zero. */
function fit(points) {
  let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of points) {
    const w = 1 / (p.se * p.se + 0.05);
    sw += w; sx += w * p.search; sy += w * p.mean; sxx += w * p.search * p.search; sxy += w * p.search * p.mean;
  }
  const slope = (sw * sxy - sx * sy) / (sw * sxx - sx * sx);
  const at0 = (sy - slope * sx) / sw;
  const bias = sx / sw - sy / sw;
  return { n: points.length, slope: +slope.toFixed(2), breakEven: +(-at0 / slope).toFixed(2), meanBias: +bias.toFixed(3), biasSe: +Math.sqrt(1 / sw).toFixed(3) };
}
const groups = new Map();
for (const r of rows) {
  for (const kind of ["call", "alone"]) {
    if (!r[kind]) continue;
    for (const key of [`${kind} round ${r.round} seat ${r.position}`, `${kind} round ${r.round}`, `${kind} all`]) {
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r[kind]);
    }
  }
}
for (const key of [...groups.keys()].sort()) console.log(key, JSON.stringify(fit(groups.get(key))));
