import type { Point, ShapeObject } from '../../types/canvas';
import { shapeBounds } from './transform';
import { Viewport } from '../engine/Viewport';

export interface Guide {
  kind: 'ruler'|'protractor'|'compass';
  x: number;
  y: number;
  radius: number;
  rotation: number;
  degrees: number;
}

export const radians = (degrees:number)=>degrees*Math.PI/180;

export function projectRuler(p:Point,g:Guide,zoom:number,locked=false):Point {
  if(g.kind!=='ruler')return p;
  const c=Math.cos(radians(g.rotation)),s=Math.sin(radians(g.rotation));
  const d=(p.x-g.x)*c+(p.y-g.y)*s;
  if(!locked && (Math.abs(d)>g.radius || Math.abs((p.y-g.y)*c-(p.x-g.x)*s)*zoom>12))return p;
  return {...p,x:g.x+d*c,y:g.y+d*s};
}

export function constructGuide(g:Guide,pageId:string,color:string,width:number):ShapeObject {
  const {x,y,radius:r,rotation,degrees}=g;
  const point=(x:number,y:number):Point=>({x,y,t:0,pressure:.5});
  const polar=(angle:number)=>point(x+r*Math.cos(radians(angle)),y+r*Math.sin(radians(angle)));
  const base={pageId,id:'shape-'+crypto.randomUUID(),createdAt:Date.now(),style:{color,width}};
  if(g.kind==='compass' && degrees===360) {
    const shape:ShapeObject={...base,type:'ellipse',anchor:point(x-r,y-r),end:point(x+r,y+r),
      bounds:{minX:x-r-width,minY:y-r-width,maxX:x+r+width,maxY:y+r+width}};
    return shape;
  }
  const steps=Math.max(2,Math.min(2048,Math.ceil(radians(degrees)*Math.sqrt(r/.4))));
  const path=g.kind==='ruler'?[polar(rotation+180),polar(rotation)]:
    g.kind==='protractor'?[polar(rotation),point(x,y),polar(rotation-degrees)]:
    Array.from({length:steps+1},(_,i)=>polar(rotation-degrees*i/steps));
  const bounds=Viewport.computeBounds(path,0);
  const cx=(bounds.minX+bounds.maxX)/2,cy=(bounds.minY+bounds.maxY)/2;
  const shape:ShapeObject={...base,type:'polyline',anchor:point(bounds.minX,bounds.minY),
    end:point(bounds.maxX,bounds.maxY),vertices:path.map(p=>[p.x-cx,p.y-cy]),bounds};
  shape.bounds=shapeBounds(shape);
  return shape;
}
