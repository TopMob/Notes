import React, { useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useCanvasStore } from '../../store/useCanvasStore';
import { Viewport } from '../../canvas/engine/Viewport';
import { shapePoint } from '../../canvas/stroke/transform';
import { snapPoint } from '../../canvas/stroke/construction';
import type { AABB, Camera, ViewportSize, ShapeObject, Point } from '../../types/canvas';

export function InkHandles({ bounds: b, camera, size, shape }: { shape?: ShapeObject; bounds: AABB; camera: Camera; size: ViewportSize }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; angle: number; radius: number; rotate: boolean }>();
  const [preview, setPreview] = useState('');
  const p = Viewport.worldToScreen({ x: b.minX, y: b.minY }, camera, size);
  const start = (e: React.PointerEvent<HTMLButtonElement>, rotate: boolean) => {
    e.stopPropagation();
    if (e.button || !box.current || drag.current) return;
    const rect = box.current.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x, y, rotate, angle: Math.atan2(e.clientY - y, e.clientX - x),
      radius: Math.max(1, Math.hypot(e.clientX - x, e.clientY - y)) };
  };
  const update = (e: React.PointerEvent, finish = false) => {
    e.stopPropagation();
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    const angle = Math.atan2(dy, dx) - d.angle;
    const scale = Math.min(10, Math.max(.1, Math.hypot(dx, dy) / d.radius));
    if (finish) {
      drag.current = undefined;
      setPreview('');
      if (Math.abs(d.rotate ? angle : scale - 1) > .001)
        useCanvasStore.getState().editSelection(d.rotate ? { angle } : { scale });
    } else setPreview(d.rotate ? 'rotate(' + angle + 'rad)' : 'scale(' + scale + ')');
  };
  const endpoints = shape && ['line','arrow','curve'].includes(shape.type) ? shape : undefined;
  const handle = (key:'anchor'|'end'|'bend', pt:Point) => {
    const screen = Viewport.worldToScreen(pt,camera,size);
    return <button title={key==='bend'?'Изменить изгиб':key==='anchor'?'Начало линии':'Конец линии'}
      style={{left:screen.x-p.x+10,top:screen.y-p.y+10,background:'#9652c9',cursor:'move'}}
      onPointerDown={e=>{
        e.stopPropagation();
        if (e.button===0) e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={e=>{
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const rect=box.current!.getBoundingClientRect();
        e.currentTarget.style.left=(e.clientX-rect.x)+'px';
        e.currentTarget.style.top=(e.clientY-rect.y)+'px';
      }}
      onLostPointerCapture={e=>{
        e.currentTarget.style.left=(screen.x-p.x+10)+'px';
        e.currentTarget.style.top=(screen.y-p.y+10)+'px';
      }}
      onPointerUp={e=>{
        e.stopPropagation();
        if (!e.currentTarget.hasPointerCapture(e.pointerId))return;
        const rect=box.current!.getBoundingClientRect();
        const pos={x:e.clientX-rect.x+p.x-10,y:e.clientY-rect.y+p.y-10};
        if(Math.hypot(pos.x-screen.x,pos.y-screen.y)<2)return;
        const state=useCanvasStore.getState();
        const raw={...pt,...Viewport.screenToWorld(pos,camera,size)};
        const point=snapPoint(raw,state.drawing,state.background,camera.zoom,state.spatialIndex);
        state.editSelection({endpoint:{key,point}});
      }}/>;
  };
  const bendPoint = (s:ShapeObject) => {
    const a=s.anchor,b=s.end,k=(s.style.bend??.5)/2;
    return shapePoint(s,{...a,x:(a.x+b.x)/2-(b.y-a.y)*k,y:(a.y+b.y)/2+(b.x-a.x)*k});
  };
  return <div ref={box} className="ink-handles" style={{ left: p.x - 10, top: p.y - 10,
    width: (b.maxX - b.minX) * camera.zoom + 20, height: (b.maxY - b.minY) * camera.zoom + 20, transform: preview }}
    onPointerMove={e => update(e)} onPointerUp={e => update(e,true)}
    onLostPointerCapture={e => { e.stopPropagation(); drag.current = undefined; setPreview(''); }}
    onDoubleClick={e => e.stopPropagation()}>
    {['0','100%'].flatMap(left => ['0','100%'].map(top =>
      <button key={left+top} title="Изменить размер" style={{ left, top, cursor: left===top?'nwse-resize':'nesw-resize' }}
        onPointerDown={e => start(e,false)} />))}
    {endpoints && <>
      {handle('anchor',shapePoint(endpoints,endpoints.anchor))}
      {handle('end',shapePoint(endpoints,endpoints.end))}
      {endpoints.type==='curve' && handle('bend',bendPoint(endpoints))}
    </>}
    <button title="Повернуть выделение" style={{ left: '50%', top: -23, width: 23, height: 23, cursor: 'grab' }}
      onPointerDown={e => start(e,true)}><RotateCw size={14}/></button>
  </div>;
}
