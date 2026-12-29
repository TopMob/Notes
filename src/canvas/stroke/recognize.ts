import type { Point, ShapeObject } from '../../types/canvas';
import { simplifyDouglasPeucker } from './simplify';
import { Viewport } from '../engine/Viewport';
import { shapeBounds } from './transform';

export function recognize(points:Point[],zoom:number,pageId:string,color:string,width:number): ShapeObject | null {
  if(points.length<5)return null;
  const {minX:x,minY:y,maxX,maxY}=Viewport.computeBounds(points,0);
  const w=maxX-x,h=maxY-y,min=Math.min(w,h);
  if(min*zoom<28)return null;
  const a=points[0],b=points[points.length-1];
  const distance=(p:Point,q:Point)=>Math.hypot(p.x-q.x,p.y-q.y);
  const shape:ShapeObject={id:'shape-'+crypto.randomUUID(),pageId,style:{color,width},createdAt:Date.now(),
    anchor:{...a,x,y},end:{...b,x:maxX,y:maxY},type:'rect',bounds:Viewport.computeBounds(points,width)};
  if(distance(a,b)>min*.22) {
    // A single-stroke arrow: long shaft, wing, return to tip, second wing.
    const path=simplifyDouglasPeucker(points,Math.hypot(w,h)*.035);
    if(path.length!==5)return null;
    const [,tip,l,back,r]=path;
    const length=distance(a,tip);
    const cross=(p:Point)=>(p.x-tip.x)*(a.y-tip.y)-(p.y-tip.y)*(a.x-tip.x);
    const wing=(p:Point)=>distance(p,tip)<length*.55 && distance(p,tip)>length*.07 && distance(p,a)<length;
    if(distance(tip,back)>length*.1||!wing(l)||!wing(r)||cross(l)*cross(r)>=0)return null;
    shape.type='arrow';shape.anchor=a;shape.end=tip;
    shape.bounds=shapeBounds(shape);
    return shape;
  }
  let area=0,travel=0,radial=0,edge=0;
  for(let i=0;i<points.length;i++){
    const p=points[i],q=points[(i+1)%points.length];
    area+=(p.x-x)*(q.y-y)-(q.x-x)*(p.y-y);
    travel+=distance(p,q);
    const u=(p.x-x)/w,v=(p.y-y)/h;
    radial+=Math.abs(Math.hypot(2*u-1,2*v-1)-1);
    edge+=Math.min(u,v,1-u,1-v);
  }
  const ratio=Math.abs(area)/(2*w*h);
  if(travel>(w+h)*2.5)return null;
  if(ratio>.82 && edge/points.length<.07)return shape;
  if(ratio>.63 && ratio<.9 && radial/points.length<.12){
    shape.type='ellipse';
    if(Math.abs(w-h)<min*.1){
      shape.end.x=x+(w+h)/2;shape.end.y=y+(w+h)/2;
      shape.bounds=shapeBounds(shape);
    }
    return shape;
  }
  if(ratio<.25||ratio>.62)return null;
  const corners=simplifyDouglasPeucker([...points,a],min*.09).slice(0,-1);
  if(corners.length!==3)return null;
  shape.type='polygon';
  shape.vertices=corners.map(p=>[p.x-x-w/2,p.y-y-h/2]);
  return shape;
}
