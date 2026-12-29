import { constructionPath, axisTicks } from './construction';
import { shapePoint } from './transform';
import { difference, intersection } from 'polyclip-ts';
import type { Point, Stroke, ShapeObject } from '../../types/canvas';
import type { SpatialItem } from '../engine/SpatialIndex';
import { Viewport } from '../engine/Viewport';
import { itemTime } from '../engine/contentUpdates';
import { capsule, polygon, splitPath, type Region } from './cut';
import { axisGeometry } from './shapes';

type XY = Pick<Point, 'x' | 'y'>;
type Ring = [number, number][];
type Mask = { region: Region; boundary: () => Ring };
export interface Cut {
  source: SpatialItem;
  inside: Stroke[];
  outside: Stroke[];
}

export function eraserMask(a: XY, b: XY, radius: number, width: number): Mask {
  return {
    region: capsule(a, b, radius + width / 2),
    // Filled areas need a polygon. All line intersections are analytic.
    boundary: () => {
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const points: Ring = [];
      for (const index of [0, 1]) {
        const center = index ? a : b;
        const start = !index ? angle - Math.PI / 2 : angle + Math.PI / 2;
        for (let i = 0; i <= 32; i++) {
          const t = start + i * Math.PI / 32;
          points.push([center.x + radius * Math.cos(t), center.y + radius * Math.sin(t)]);
        }
      }
      return points;
    },
  };
}

export function lassoMask(vertices: XY[]): Mask {
  return { region: polygon(vertices), boundary: () => vertices.map(p => [p.x, p.y]) };
}

const point = (x: number, y: number): Point => ({ x, y, t: 0, pressure: .5 });

// Retain the original parametric shape until a real cut occurs.
function contours(shape: ShapeObject): Stroke[] {
  const { anchor: a, end: b, style } = shape;
  const { left, right, top, bottom, originX: x, originY: y } = axisGeometry(shape);
  const path = (raw: Point[], filled = false): Stroke => {
    const points = raw.map(p => shapePoint(shape, p));
    if (raw[0] === raw[raw.length - 1]) points[points.length - 1] = points[0];
    return {
    id: '', pageId: shape.pageId, tool: 'pen', points, color: style.color,
    baseWidth: style.width, opacity: 1, blendMode: 'source-over',
    pathMode: filled ? 'fill' : 'polyline',
    ...(style.dashed && !filled ? { dashOffset: 0 } : {}),
    bounds: Viewport.computeBounds(points, style.width), createdAt: itemTime(shape),
    };
  };
  const head = (tip: Point, l: Point, r: Point) => path([{ ...tip, ringStart: true }, l, r], true);
  const closed = (points:Point[]) => style.filled && points[0]===points[points.length-1]
    ? [path(points,true),path(points)] : [path(points)];
  const outline = constructionPath(shape);
  if (outline) return closed(outline);
  switch (shape.type) {
    case 'line': return [path([a,b])];
    case 'ellipse': {
      const rx = (right - left) / 2, ry = (bottom - top) / 2;
      if (!rx || !ry) return [];
      // Sagitta <= 0.05 world pixels, with a cap for extreme imports.
      const count = Math.min(4096, 4 * Math.ceil(Math.max(8, Math.PI * Math.sqrt(10 * Math.max(rx, ry)) / 4)));
      const points = Array.from({ length: count }, (_, i) => {
        const t = i * 2 * Math.PI / count;
        return point(left + rx + rx * Math.cos(t), top + ry + ry * Math.sin(t));
      });
      return closed([...points,points[0]]);
    }
    case 'arrow': {
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const size = Math.max(12, style.width * 3.5);
      const wing = (t: number) => point(b.x - size * Math.cos(t), b.y - size * Math.sin(t));
      const parts=[path([a,b]),head(b,wing(angle-Math.PI/6),wing(angle+Math.PI/6))];
      if (style.doubleArrow) {
        const back = (t:number) => point(a.x+size*Math.cos(t),a.y+size*Math.sin(t));
        parts.push(head(a,back(angle-Math.PI/6),back(angle+Math.PI/6)));
      }
      return parts;
    }
    case 'axis': return [
      ...axisTicks(shape).map(points=>path(points)),
      path([point(x, bottom), point(x, top)]),
      head(point(x, top), point(x - 5, top + 10), point(x + 5, top + 10)),
      path([point(left, y), point(right, y)]),
      head(point(right, y), point(right - 10, y - 5), point(right - 10, y + 5)),
    ];
    default: return [];
  }
}

function splitFill(stroke: Stroke, mask: Mask, result: Cut) {
  const rings: Ring[] = [];
  for (const p of stroke.points) {
    if (!rings.length || p.ringStart) rings.push([]);
    rings[rings.length - 1].push([p.x, p.y]);
  }
  const boundary = [mask.boundary()];
  const b = stroke.bounds;
  const vertices = boundary[0];
  if (vertices.every(([x])=>x<b.minX) || vertices.every(([x])=>x>b.maxX) ||
      vertices.every(([,y])=>y<b.minY) || vertices.every(([,y])=>y>b.maxY)) {
    result.outside.push({ ...stroke });
    return;
  }
  const convert = (poly: Ring[]): Stroke => {
    const points = poly.flatMap(ring => ring.map(([x, y], i) => ({ ...point(x, y), ringStart: i === 0 })));
    return { ...stroke, points, bounds: Viewport.computeBounds(points, 0) };
  };
  const inside = intersection(rings, boundary);
  if (!inside.length) {
    result.outside.push({ ...stroke });
    return;
  }
  result.inside.push(...inside.map(convert));
  result.outside.push(...difference(rings, boundary).map(convert));
}

export function cutItem(source: SpatialItem, mask: Mask): Cut | null {
  const result: Cut = { source, inside: [], outside: [] };
  for (const stroke of 'points' in source ? [source] : contours(source)) {
    if (stroke.pathMode === 'fill') {
      splitFill(stroke, mask, result);
      continue;
    }
    const parts = splitPath(stroke.points, mask.region);
    const first = parts[0], last = parts[parts.length - 1];
    // Join the two parts meeting at a closed outline's arbitrary start.
    if (parts.length > 1 && first.inside === last.inside && stroke.dashOffset === undefined &&
        stroke.points[0] === stroke.points[stroke.points.length - 1]) {
      first.points = last.points.concat(first.points.slice(1));
      parts.pop();
    }
    for (const part of parts) {
      const { points, inside, offset } = part;
      (inside ? result.inside : result.outside).push({
        ...stroke, points, pathMode: 'polyline', bounds: Viewport.computeBounds(points, stroke.baseWidth),
        ...(stroke.dashOffset !== undefined ? { dashOffset: (stroke.dashOffset + offset) % 14 } : {}),
      });
    }
  }
  if (!result.inside.length) return null;
  if (result.outside.length) {
    for (const piece of [...result.outside, ...result.inside]) piece.id = 'stroke-' + crypto.randomUUID();
    if ('points' in source) result.outside[0].id = source.id;
  }
  return result;
}
