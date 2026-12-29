import React, { useState } from 'react';
import { useCanvasStore } from '../../store/useCanvasStore';
import { Viewport } from '../../canvas/engine/Viewport';
import { shapeStyle, snapPoint } from '../../canvas/stroke/construction';
import { snapShapeEndPoint } from '../../canvas/stroke/shapes';
import type { Point, ViewportSize } from '../../types/canvas';

export function PolylineDraft({size}:{size:ViewportSize}) {
  const [points, setPoints] = useState<Point[]>([]);
  const [hover, setHover] = useState<Point>();
  const camera = useCanvasStore(s=>s.camera);
  const color = useCanvasStore(s=>s.shapeColor);
  const width = useCanvasStore(s=>s.shapeWidth);
  const drawing = useCanvasStore(s=>s.drawing);
  const position = (e:React.PointerEvent<SVGSVGElement>)=>{
    const rect=e.currentTarget.getBoundingClientRect();
    const raw=Viewport.screenToWorld({x:e.clientX-rect.x,y:e.clientY-rect.y},camera,size);
    const s=useCanvasStore.getState();
    const p=snapPoint({...raw,pressure:.5,t:0},drawing,s.background,camera.zoom,s.spatialIndex);
    return points.length && (e.shiftKey || drawing.angle) ? snapShapeEndPoint(points[points.length-1],p,'line') : p;
  };
  const finish = (closed:boolean)=>{
    const s=useCanvasStore.getState();
    if (!s.currentPageId || points.length<(closed?3:2)) return;
    const b=Viewport.computeBounds(points,0);
    const x=(b.minX+b.maxX)/2, y=(b.minY+b.maxY)/2;
    s.addShape({id:'shape-'+crypto.randomUUID(),pageId:s.currentPageId,createdAt:Date.now(),
      type:closed?'polygon':'polyline',style:shapeStyle(drawing,color,width),
      anchor:{...points[0],x:b.minX,y:b.minY}, end:{...points[0],x:b.maxX,y:b.maxY},
      vertices:points.map(p=>[p.x-x,p.y-y]),bounds:Viewport.computeBounds(points,width)});
    setPoints([]); setHover(undefined);
  };
  const path=(hover && points.length?[...points,hover]:points).map(p=>Viewport.worldToScreen(p,camera,size));
  return <div className="draft-layer" onPointerDown={e=>e.stopPropagation()} onPointerMove={e=>e.stopPropagation()}
    onPointerUp={e=>e.stopPropagation()} onDoubleClick={e=>e.stopPropagation()}>
    <svg width="100%" height="100%" style={{cursor:'crosshair',touchAction:'none'}}
      onPointerMove={e=>setHover(position(e))}
      onPointerDown={e=>{
        if(e.button===2){setPoints(points.slice(0,-1));return;}
        if(e.button!==0)return;
        const p=position(e),last=points[points.length-1];
        if(!last||Math.hypot(last.x-p.x,last.y-p.y)*camera.zoom>1)setPoints([...points,p]);
      }}>
      <polyline points={path.map(p=>p.x+','+p.y).join(' ')} stroke={color} fill="none" strokeWidth={width*camera.zoom}/>
      {path.slice(0,points.length).map((p,i)=><circle key={i} cx={p.x} cy={p.y} r={4} fill="#9355cc"/>)}
    </svg>
    <div className="draft-actions">
      <button disabled={points.length<2} onClick={()=>finish(false)}>Готово</button>
      <button disabled={points.length<3} onClick={()=>finish(true)}>Замкнуть</button>
      <button disabled={!points.length} onClick={()=>setPoints(points.slice(0,-1))}>− точка</button>
      <button onClick={()=>useCanvasStore.getState().setActiveTool('cursor')}>Выйти</button>
    </div>
  </div>;
}
