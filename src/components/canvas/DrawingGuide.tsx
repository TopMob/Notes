import React, { useRef } from 'react';
import { Move, RotateCw, X } from 'lucide-react';
import { useCanvasStore } from '../../store/useCanvasStore';
import { Viewport } from '../../canvas/engine/Viewport';
import { constructGuide, radians, type Guide } from '../../canvas/stroke/guides';
import type { Camera, ViewportSize } from '../../types/canvas';

export function DrawingGuide({g,camera,size}:{g:Guide;camera:Camera;size:ViewportSize}) {
  const drag=useRef<{mode:string;x:number;y:number;initial:Guide}>();
  const {x,y}=Viewport.worldToScreen(g,camera,size);
  const r=g.radius*camera.zoom;
  const ruler=g.kind==='ruler', compass=g.kind==='compass';
  const update=(patch:Partial<Guide>)=>useCanvasStore.setState({guide:{...g,...patch}});
  const stop=(e:React.SyntheticEvent)=>e.stopPropagation();
  const start=(e:React.PointerEvent<HTMLButtonElement>,mode:string)=>{
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={mode,x:e.clientX,y:e.clientY,initial:g};
  };
  const move=(e:React.PointerEvent<HTMLDivElement>)=>{
    e.stopPropagation();
    const d=drag.current;
    if(!d)return;
    if(d.mode==='move') {
      update({x:d.initial.x+(e.clientX-d.x)/camera.zoom,y:d.initial.y+(e.clientY-d.y)/camera.zoom});
      return;
    }
    const rect=e.currentTarget.getBoundingClientRect();
    const dx=e.clientX-rect.x-x,dy=e.clientY-rect.y-y;
    const angle=Math.round(Math.atan2(dy,dx)*180/Math.PI);
    if(d.mode==='measure')update({degrees:Math.min(compass?360:180,Math.max(1,(g.rotation-angle+360)%360 || 360))});
    else update({rotation:angle,radius:Math.min(2000,Math.max(10,Math.round(Math.hypot(dx,dy)/camera.zoom)))});
  };
  const draw=()=>{
    const s=useCanvasStore.getState();
    if(s.currentPageId)s.addShape(constructGuide(g,s.currentPageId,s.penColor,s.penWidth));
  };
  const cos=Math.cos(radians(g.degrees)),sin=Math.sin(radians(g.degrees));
  const handle=(mode:string,title:string,left:number,top:number,icon:React.ReactNode)=>
    <button className="guide-handle" title={title} style={{left,top}} onPointerDown={e=>start(e,mode)}>{icon}</button>;
  const tickStep=camera.zoom<.6?50:camera.zoom<1.6?10:5;
  const n=Math.floor(g.radius/tickStep);
  return <div className="draft-layer guide" style={{pointerEvents:'none'}} onPointerDown={stop}
    onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onDoubleClick={stop}
    onLostPointerCapture={e=>{stop(e);drag.current=undefined;}}>
    <div style={{position:'absolute',left:x,top:y,transform:'rotate('+g.rotation+'deg)'}}>
      <svg width="1" height="1" style={{position:'absolute',overflow:'visible'}} stroke="#9258c8" fill="rgba(157,111,205,.14)">
        {ruler ? <>
          <rect x={-r} width={2*r} height={52} rx={2}/>
          {Array.from({length:2*n+1},(_,i)=>{
            const q=(i-n)*tickStep;
            return <g key={i} transform={'translate('+q*camera.zoom+',0)'}>
              <path d={'M0 0v'+(q%50===0?16:7)}/>
              {q%50===0 && <text y={28} textAnchor="middle" fill="#9551be" stroke="none" fontSize={10}>{q}</text>}
            </g>;
          })}
        </> : <>
          {compass ? <circle r={r} fill="none" strokeDasharray="4 5"/> :
            <path d={`M${-r} 0 A${r} ${r} 0 0 1 ${r} 0Z`}/>}
          {!compass && Array.from({length:37},(_,i)=><g key={i} transform={'rotate('+(-5*i)+')'}>
            <path d={'M'+r+' 0h-'+(i%6===0?16:7)}/>
            {i%6===0 && r>84 && <text x={r-31} transform={`rotate(${i*5},${r-31},0)`} textAnchor="middle" fontSize={11} stroke="none" fill="#9551be">{i*5}°</text>}
          </g>)}
          <path d={`M${r} 0 H0 L${r*cos} ${-r*sin}`} fill="none" strokeWidth={2}/>
          {g.degrees<360 && <path d={`M${r} 0 A${r} ${r} 0 ${g.degrees>180?1:0} 0 ${r*cos} ${-r*sin}`} strokeWidth={3} fill="none"/>}
        </>}
      </svg>
      {handle('move','Переместить инструмент',0,ruler?39:0,<Move size={14}/>)}
      {handle('turn','Повернуть и изменить радиус',r,0,<RotateCw size={14}/>)}
      {!ruler && g.degrees<360 && handle('measure','Измерить угол',r*cos,-r*sin,'°')}
    </div>
    <div className="draft-actions" style={{pointerEvents:'auto',fontSize:12,alignItems:'center'}}>
      <label>{ruler?'Длина':'Радиус'} <input type="number" aria-label="Размер инструмента" value={g.radius*(ruler?2:1)}
        onChange={e=>update({radius:Math.max(10,Math.min(2000,+e.target.value/(ruler?2:1)))})}/></label>
      <label>Поворот <input type="number" value={g.rotation} onChange={e=>update({rotation:Math.min(360,Math.max(-360,+e.target.value))})}/>°</label>
      {!ruler && <label>Угол <input type="number" value={g.degrees} onChange={e=>update({degrees:Math.min(compass?360:180,Math.max(1,+e.target.value))})}/>°</label>}
      <button onClick={()=>update({x:camera.x,y:camera.y})}>В центр</button>
      <button onClick={draw}>Построить</button>
      <button title="Убрать инструмент" onClick={()=>useCanvasStore.setState({guide:null})}><X size={15}/></button>
    </div>
  </div>;
}
