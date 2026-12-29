import type { Point, ShapeObject } from '../../types/canvas';
import type { SpatialItem } from '../engine/SpatialIndex';
import { Viewport } from '../engine/Viewport';

export interface InkEdit {
  scale?: number;
  angle?: number;
  mirror?: 'x' | 'y';
  color?: string;
  width?: number;
  group?: boolean;
  offset?: number;
  endpoint?: { key:'anchor'|'end'|'bend'; point:Point };
}

export function shapeCenter(shape: ShapeObject) {
  return { x: (shape.anchor.x + shape.end.x) / 2, y: (shape.anchor.y + shape.end.y) / 2 };
}

export function shapePoint(shape: ShapeObject, p: Point): Point {
  if (!shape.rotation && !shape.reflected) return p;
  const c = shapeCenter(shape);
  const a = shape.rotation || 0;
  const x = (p.x - c.x) * (shape.reflected ? -1 : 1), y = p.y - c.y;
  return { ...p, x: c.x + x * Math.cos(a) - y * Math.sin(a), y: c.y + x * Math.sin(a) + y * Math.cos(a) };
}

export function shapeBounds(s: ShapeObject) {
  const { anchor: a, end: b } = s;
  const corners = ['line','arrow','curve'].includes(s.type) ? [a, b] : [a, b, { ...a, y: b.y }, { ...b, y: a.y }];
  if (s.type === 'curve') {
    const k=s.style.bend ?? .5;
    corners.push({...a,x:(a.x+b.x)/2-(b.y-a.y)*k,y:(a.y+b.y)/2+(b.x-a.x)*k});
  }
  const pad = s.type === 'arrow' ? Math.max(12, s.style.width * 3.5) :
    s.type === 'axis' ? Math.max(10, s.style.width) : s.style.width;
  return Viewport.computeBounds(corners.map(p => shapePoint(s, p)), pad);
}

export function transformInk(items: SpatialItem[], edit: InkEdit): SpatialItem[] {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const { bounds: b } of items) {
    left = Math.min(left, b.minX); right = Math.max(right, b.maxX);
    top = Math.min(top, b.minY); bottom = Math.max(bottom, b.maxY);
  }
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  const scale = edit.scale ?? 1, angle = edit.angle ?? 0, offset = edit.offset ?? 0;
  const map = (p: { x: number; y: number }) => {
    const x = (p.x - cx) * scale * (edit.mirror === 'x' ? -1 : 1);
    const y = (p.y - cy) * scale * (edit.mirror === 'y' ? -1 : 1);
    return { x: cx + offset + x * Math.cos(angle) - y * Math.sin(angle),
      y: cy + offset + y * Math.cos(angle) + x * Math.sin(angle) };
  };
  const groupId = edit.group ? crypto.randomUUID() : undefined;
  return items.map(item => {
    const group = edit.group === undefined ? {} : { groupId };
    if ('points' in item) {
      const points = item.points.map(p => ({ ...p, ...map(p) }));
      const baseWidth = edit.width ?? item.baseWidth;
      return { ...item, ...group, points, baseWidth, color: edit.color ?? item.color,
        bounds: Viewport.computeBounds(points, baseWidth) };
    }
    if (edit.endpoint && ['line','arrow','curve'].includes(item.type)) {
      // Bake the current orientation into the endpoints before moving one.
      let anchor = shapePoint(item,item.anchor), end = shapePoint(item,item.end);
      let bend = (item.style.bend ?? .5) * (item.reflected ? -1 : 1);
      const {key,point} = edit.endpoint;
      if (key === 'anchor') anchor = point;
      else if (key === 'end') end = point;
      else {
        const dx = end.x-anchor.x, dy = end.y-anchor.y;
        const cross = dx*(point.y-anchor.y)-dy*(point.x-anchor.x);
        bend = Math.max(-2, Math.min(2, 2*cross/Math.max(.001,dx*dx+dy*dy)));
      }
      const updated = { ...item, anchor, end, rotation:0, reflected:false, style:{...item.style,bend} };
      return { ...updated, bounds:shapeBounds(updated) };
    }
    const center = shapeCenter(item), next = map(center);
    const local = (p: Point) => ({ ...p, x: next.x + (p.x - center.x) * scale, y: next.y + (p.y - center.y) * scale });
    const rotation = (item.rotation || 0) * (edit.mirror ? -1 : 1) + angle + (edit.mirror === 'y' ? Math.PI : 0);
    const shape: ShapeObject = { ...item, ...group,
      vertices: item.vertices?.map(([x,y])=>[x*scale,y*scale]), anchor: local(item.anchor), end: local(item.end), rotation,
      reflected: !!item.reflected !== !!edit.mirror,
      style: { ...item.style, color: edit.color ?? item.style.color, width: edit.width ?? item.style.width } };
    return { ...shape, bounds: shapeBounds(shape) };
  });
}
