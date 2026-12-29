import type { CanvasBackground, Point, ShapeObject } from '../../types/canvas';
import type { SpatialIndex } from '../engine/SpatialIndex';
import { shapePoint } from './transform';

export interface DrawingOptions {
  snapGrid: boolean;
  snapEnds: boolean;
  angle: boolean;
  dashed: boolean;
  filled: boolean;
  round: boolean;
  doubleArrow: boolean;
  ticks: boolean;
  bend: number;
  sides: number;
}

export const initialDrawing: DrawingOptions = {
  snapGrid:false, snapEnds:false, angle:false, dashed:false, filled:false, round:false,
  doubleArrow:false, ticks:false, bend:.5, sides:6,
};

export function snapPoint(p: Point, opts: DrawingOptions, bg: CanvasBackground, zoom: number, index: SpatialIndex): Point {
  if (opts.snapEnds) {
    let best = 10 / zoom, target: Point | undefined;
    const items = index.query({ minX:p.x-best, minY:p.y-best, maxX:p.x+best, maxY:p.y+best });
    for (const item of items) {
      const ends = 'points' in item ? [item.points[0],item.points[item.points.length-1]] :
        (constructionPath(item) ?? [item.anchor,item.end]).map(q=>shapePoint(item,q));
      for (const q of ends) {
        if (!q) continue;
        const d = Math.hypot(p.x-q.x,p.y-q.y);
        if (d < best) { best = d; target = q; }
      }
    }
    if (target) return { ...p, x:target.x, y:target.y };
  }
  if (!opts.snapGrid) return p;
  const step = bg==='grid-large'?40:bg==='ruled'?32:20;
  return { ...p, x:Math.round(p.x/step)*step, y:Math.round(p.y/step)*step };
}

export function shapeStyle(options: DrawingOptions, color: string, width: number): ShapeObject['style'] {
  const { dashed,filled,round,doubleArrow,ticks,bend,sides }=options;
  return { color,width,dashed,filled,round,doubleArrow,ticks,bend,sides };
}

const pt = (x:number,y:number):Point => ({x,y,pressure:.5,t:0});
function close(points:Point[]) { return points.length ? [...points,points[0]] : []; }

// Shared by screen rendering, export, hit testing, partial erasing and lasso.
export function constructionPath(shape: ShapeObject): Point[] | null {
  const {anchor:a,end:b,type,style} = shape;
  const x = Math.min(a.x,b.x), y = Math.min(a.y,b.y);
  const w = Math.abs(b.x-a.x), h = Math.abs(b.y-a.y);
  const cx=x+w/2, cy=y+h/2;
  switch (type) {
    case 'triangle': return close([pt(cx,a.y),pt(b.x,b.y),pt(a.x,b.y)]);
    case 'right-triangle': return close([a,pt(a.x,b.y),b]);
    case 'polyline':
    case 'polygon': {
      if (shape.vertices?.length) {
        const points=shape.vertices.map(([dx,dy])=>pt(cx+dx,cy+dy));
        return type==='polygon'?close(points):points;
      }
      if (type==='polyline') return [a,b];
      const n = Math.min(24,Math.max(3,Math.round(style.sides || 6)));
      return close(Array.from({length:n},(_,i)=>pt(cx+w/2*Math.sin(i*2*Math.PI/n),cy-h/2*Math.cos(i*2*Math.PI/n))));
    }
    case 'rect': {
      const r=style.round ? Math.min(18,w/4,h/4) : 0;
      if (!r) return close([pt(x,y),pt(x+w,y),pt(x+w,y+h),pt(x,y+h)]);
      const corners=[[x+w-r,y+r],[x+w-r,y+h-r],[x+r,y+h-r],[x+r,y+r]];
      return close(corners.flatMap(([px,py],i)=>Array.from({length:13},(_,j)=>{
        const t=(i-1+j/12)*Math.PI/2;
        return pt(px+r*Math.cos(t),py+r*Math.sin(t));
      })));
    }
    case 'arc':
    case 'curve': {
      const bend=style.bend ?? .5;
      const n=Math.max(32,Math.min(1024,Math.ceil(Math.sqrt(w+h)*5)));
      return Array.from({length:n+1},(_,i)=>{
        const t=i/n;
        if(type==='arc') return pt(a.x+(b.x-a.x)*(1-Math.cos(t*Math.PI))/2,b.y+(a.y-b.y)*Math.sin(t*Math.PI));
        const k=2*t*(1-t)*bend;
        return pt(a.x+(b.x-a.x)*t-(b.y-a.y)*k,a.y+(b.y-a.y)*t+(b.x-a.x)*k);
      });
    }
    default: return null;
  }
}

export function axisTicks(s: ShapeObject): Point[][] {
  if (!s.style.ticks) return [];
  const {anchor:a,end:b}=s;
  const cx=(a.x+b.x)/2,cy=(a.y+b.y)/2;
  const ticks:Point[][]=[];
  for(const sign of [-1,1]) {
    for(let i=20;i<Math.min(4020,Math.abs(a.x-b.x)/2-10);i+=20)
      ticks.push([pt(cx+i*sign,cy-4),pt(cx+i*sign,cy+4)]);
    for(let i=20;i<Math.min(4020,Math.abs(a.y-b.y)/2-10);i+=20)
      ticks.push([pt(cx-4,cy+i*sign),pt(cx+4,cy+i*sign)]);
  }
  return ticks;
}
