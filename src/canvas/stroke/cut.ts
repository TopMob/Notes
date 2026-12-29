import type { Point } from '../../types/canvas';

type XY = Pick<Point, 'x' | 'y'>;
const EPS = 1e-9;
export interface Region {
  contains(p: XY): boolean;
  crossings(a: XY, b: XY, add: (t: number) => void): void;
}

export function interpolate(a: Point, b: Point, t: number): Point {
  if (t <= EPS) return a;
  if (t >= 1 - EPS) return b;
  return {
    x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t,
    pressure: (a.pressure ?? .5) * (1 - t) + (b.pressure ?? .5) * t,
    t: (a.t ?? 0) * (1 - t) + (b.t ?? 0) * t,
  };
}

// A moving round eraser sweeps a capsule. Intersect the two end circles
// and parallel sides, then classify intervals to discard internal seams.
export function capsule(start: XY, end: XY, radius: number): Region {
  const x = end.x - start.x, y = end.y - start.y;
  const length = Math.hypot(x, y);
  const ux = x / (length || 1), uy = y / (length || 1);
  const r2 = radius * radius;
  return {
    contains(p) {
      const px = p.x - start.x, py = p.y - start.y;
      const d = Math.max(0, Math.min(length, px * ux + py * uy));
      return (px - ux * d) ** 2 + (py - uy * d) ** 2 < r2;
    },
    crossings(a, b, add) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const square = dx * dx + dy * dy;
      if (!square) return;
      const circle = (center: XY) => {
        const px = a.x - center.x, py = a.y - center.y;
        const disc = r2 * square - (px * dy - py * dx) ** 2;
        if (disc <= 0) return;
        const dot = -px * dx - py * dy;
        add((dot - Math.sqrt(disc)) / square);
        add((dot + Math.sqrt(disc)) / square);
      };
      circle(start);
      if (!length) return;
      circle(end);
      const n = dx * uy - dy * ux;
      if (!n) return;
      const base = (a.x - start.x) * uy - (a.y - start.y) * ux;
      for (const offset of [-radius, radius]) {
        const t = (offset - base) / n;
        const d = (a.x + t * dx - start.x) * ux + (a.y + t * dy - start.y) * uy;
        if (d >= 0 && d <= length) add(t);
      }
    },
  };
}

export function polygon(vertices: XY[]): Region {
  const edges = vertices.map((p, i) => {
    const q = vertices[(i + 1) % vertices.length];
    return { p, q, x: q.x - p.x, y: q.y - p.y };
  });
  return {
    contains(a) {
      let inside = false;
      for (const { p, q, x, y } of edges) {
        if ((p.y > a.y) !== (q.y > a.y) && a.x < p.x + (a.y - p.y) * x / y) inside = !inside;
      }
      return inside;
    },
    crossings(a, b, add) {
      const dx = b.x - a.x, dy = b.y - a.y;
      for (const { p, x, y } of edges) {
        const det = dx * y - dy * x;
        if (!det) continue;
        const u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / det;
        if (u >= -EPS && u <= 1 + EPS) add(((p.x - a.x) * y - (p.y - a.y) * x) / det);
      }
    },
  };
}

export interface Piece { points: Point[]; inside: boolean; offset: number }

// Only add vertices at real transitions. Long straight segments cost the
// same as short ones, even for sparse pen events or imported drawings.
export function splitPath(points: Point[], region: Region): Piece[] {
  if (!points.length) return [];
  const pieces: Piece[] = [];
  let distance = 0;
  const cuts: number[] = [];
  const add = (t: number) => { if (t > EPS && t < 1 - EPS) cuts.push(t); };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!length) continue;
    cuts.length = 0;
    region.crossings(a, b, add);
    cuts.sort((x, y) => x - y);
    cuts.push(1);
    let from = 0;
    for (const to of cuts) {
      if (to - from <= EPS) continue;
      const inside = region.contains(interpolate(a, b, (from + to) / 2));
      let last = pieces[pieces.length - 1];
      if (!last || last.inside !== inside) {
        const p = interpolate(a, b, from);
        if (last && from > 0) last.points.push(p);
        last = { inside, points: [p], offset: distance + from * length };
        pieces.push(last);
      }
      if (to === 1) last.points.push(b);
      from = to;
    }
    distance += length;
  }
  if (pieces.length <= 1) return [{ points, inside: pieces[0]?.inside ?? region.contains(points[0]), offset: 0 }];
  return pieces;
}
