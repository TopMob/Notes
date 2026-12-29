import type { Point } from '../../types/canvas';

// Smooth only along fairly straight runs. Keep endpoints and corners exact,
// and limit drift in screen pixels even when samples are far apart.
export function smoothPen(points: Point[], smoothing: number, zoom: number): Point[] {
  if (!smoothing || points.length < 3) return points;
  return points.map((p, i) => {
    const a = points[i - 1], b = points[i + 1];
    if (!a || !b) return p;
    const dx = p.x - a.x, dy = p.y - a.y, ex = b.x - p.x, ey = b.y - p.y;
    const l = Math.hypot(dx, dy), r = Math.hypot(ex, ey);
    if (!l || !r) return p;
    const cosine = (dx * ex + dy * ey) / (l * r);
    if (cosine <= .35) return p;
    const x = (ex * l - dx * r) / (l + r), y = (ey * l - dy * r) / (l + r);
    const weight = Math.min(1, (cosine - .35) / .65, .8 / (zoom * Math.hypot(x, y))) * smoothing / 100;
    return { ...p, x: p.x + weight * x, y: p.y + weight * y };
  });
}

// Never straighten a loop, a digit or a short mark after a pause.
export function canStraighten(points: Point[], zoom: number): boolean {
  if (points.length < 3) return false;
  const a = points[0], b = points[points.length - 1];
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  if (length * zoom < 32) return false;
  let travel = 0;
  for (let i = 1; i < points.length; i++) {
    const p = points[i], prev = points[i - 1];
    travel += Math.hypot(p.x - prev.x, p.y - prev.y);
    if (travel > length * 1.25 || Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) > length * length * .09) return false;
  }
  return true;
}
