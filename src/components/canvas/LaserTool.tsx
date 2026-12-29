import React, { useRef, useState } from 'react';

// The laser never enters the note store, history, exports or sync queue.
export function LaserTool() {
  const active=useRef<{id:number;path:string}>();
  const current=useRef<SVGPathElement>(null);
  const [trails,setTrails]=useState<{id:number;path:string}[]>([]);
  const seq=useRef(0);
  const pos=(e:React.PointerEvent<SVGSVGElement>)=>{
    const rect=e.currentTarget.getBoundingClientRect();
    return (e.clientX-rect.x)+' '+(e.clientY-rect.y);
  };
  const finish=(e:React.PointerEvent)=>{
    e.stopPropagation();
    if(active.current?.id!==e.pointerId)return;
    const line={id:++seq.current,path:active.current.path};
    setTrails(old=>[...old.slice(-29),line]);
    active.current=undefined;
    current.current?.removeAttribute('d');
  };
  return <svg className="draft-layer" width="100%" height="100%" fill="none" stroke="#ff244d" strokeWidth={4}
    strokeLinecap="round" strokeLinejoin="round" style={{cursor:'crosshair'}}
    onPointerDown={e=>{
      e.stopPropagation();
      if(active.current||e.button!==0)return;
      e.currentTarget.setPointerCapture(e.pointerId);
      active.current={id:e.pointerId,path:'M'+pos(e)+'l0 0'};
      current.current?.setAttribute('d',active.current.path);
    }}
    onPointerMove={e=>{
      e.stopPropagation();
      if(active.current?.id!==e.pointerId)return;
      active.current.path+='L'+pos(e);
      current.current?.setAttribute('d',active.current.path);
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    {trails.map(t=><path key={t.id} d={t.path} className="laser-trail"
      onAnimationEnd={()=>setTrails(old=>old.filter(item=>item!==t))}/>)}
    <path ref={current}/>
  </svg>;
}
