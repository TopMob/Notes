import React, { useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useCanvasStore } from '../../store/useCanvasStore';
import { Viewport } from '../../canvas/engine/Viewport';
import type { AABB, Camera, ViewportSize } from '../../types/canvas';

export function InkHandles({ bounds: b, camera, size }: { bounds: AABB; camera: Camera; size: ViewportSize }) {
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
  return <div ref={box} className="ink-handles" style={{ left: p.x - 10, top: p.y - 10,
    width: (b.maxX - b.minX) * camera.zoom + 20, height: (b.maxY - b.minY) * camera.zoom + 20, transform: preview }}
    onPointerMove={e => update(e)} onPointerUp={e => update(e,true)}
    onLostPointerCapture={e => { e.stopPropagation(); drag.current = undefined; setPreview(''); }}
    onDoubleClick={e => e.stopPropagation()}>
    {['0','100%'].flatMap(left => ['0','100%'].map(top =>
      <button key={left+top} title="Изменить размер" style={{ left, top, cursor: left===top?'nwse-resize':'nesw-resize' }}
        onPointerDown={e => start(e,false)} />))}
    <button title="Повернуть выделение" style={{ left: '50%', top: -23, width: 23, height: 23, cursor: 'grab' }}
      onPointerDown={e => start(e,true)}><RotateCw size={14}/></button>
  </div>;
}
