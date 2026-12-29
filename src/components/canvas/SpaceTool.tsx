import React, { useState } from 'react';
import { useCanvasStore } from '../../store/useCanvasStore';
import { Viewport } from '../../canvas/engine/Viewport';
import type { ViewportSize } from '../../types/canvas';

export function SpaceTool({size}:{size:ViewportSize}) {
  const [start,setStart]=useState<number>();
  const [y,setY]=useState<number>();
  const local=(e:React.PointerEvent)=>e.clientY-e.currentTarget.getBoundingClientRect().top;
  return <div className="draft-layer" style={{cursor:'ns-resize'}}
    onPointerDown={e=>{
      e.stopPropagation();
      if(e.button!==0 || start!==undefined) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setStart(local(e));setY(local(e));
    }}
    onPointerMove={e=>{e.stopPropagation();if(start===undefined || e.currentTarget.hasPointerCapture(e.pointerId))setY(local(e));}}
    onPointerCancel={()=>{setStart(undefined);setY(undefined);}}
    onPointerUp={e=>{
      e.stopPropagation();
      if(start===undefined || !e.currentTarget.hasPointerCapture(e.pointerId))return;
      const s=useCanvasStore.getState();
      const delta=local(e)-start;
      if (delta>=3) s.insertSpace(Viewport.screenToWorld({x:0,y:start},s.camera,size).y,delta/s.camera.zoom);
      setStart(undefined);setY(undefined);
    }}>
    {y!==undefined && <div style={{position:'absolute',top:start??y,left:0,right:0,height:Math.max(0,y-(start??y)),
      borderBlock:'1px dashed #9254c6',background:'rgba(154,85,200,.14)',pointerEvents:'none'}}/>}
    <div className="draft-actions" style={{pointerEvents:'none',fontSize:12}}>Потяни вниз, чтобы добавить место между записями</div>
  </div>;
}
