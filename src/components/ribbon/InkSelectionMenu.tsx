import { useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useCanvasStore } from '../../store/useCanvasStore';
import { RibbonDropdown } from './RibbonDropdown';

export function InkSelectionMenu() {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState(2);
  const edit = useCanvasStore(s => s.editSelection);
  const copied = useCanvasStore(s => !!s.inkClipboard.length);
  const count = useCanvasStore(s => s.selectedShapeIds.length + s.selectedStrokeIds.length);
  const [color, setColor] = useState('#7719aa');
  if (!count) return copied ? <button className="tool-btn" onClick={()=>edit('paste')}>Вставить рисунок</button> : null;
  return <div className="dropdown-wrapper">
    <button className="tool-btn" title="Изменить выделение" ref={button} onClick={()=>setOpen(!open)}>
      <SlidersHorizontal size={16}/>Изменить
    </button>
    <RibbonDropdown isOpen={open} onClose={()=>setOpen(false)} anchorRef={button} minWidth={256}>
      <div className="ink-controls">
        <button onClick={()=>edit({angle:-Math.PI/2})}>↶ 90°</button>
        <button onClick={()=>edit({angle:Math.PI/2})}>↷ 90°</button>
        <button onClick={()=>edit({scale:.8})}>Уменьшить</button>
        <button onClick={()=>edit({scale:1.25})}>Увеличить</button>
        <button onClick={()=>edit({mirror:'x'})}>Отразить ↔</button>
        <button onClick={()=>edit({mirror:'y'})}>Отразить ↕</button>
        <button onClick={()=>edit('copy')}>Копировать</button>
        <button disabled={!copied} onClick={()=>edit('paste')}>Вставить</button>
        <button style={{gridColumn:'1/-1'}} onClick={()=>edit('duplicate')}>Дублировать · Ctrl+D</button>
        <button disabled={count<2} onClick={()=>edit({group:true})}>Сгруппировать</button>
        <button onClick={()=>edit({group:false})}>Разгруппировать</button>
        <input aria-label="Цвет выделения" type="color" value={color} onChange={e=>setColor(e.target.value)}/>
        <button onClick={()=>edit({color})}>Задать цвет</button>
        <input aria-label="Толщина выделения" type="number" value={width} min={.5} max={50} step={.5}
          onChange={e=>setWidth(Math.min(50,Math.max(.5,Number(e.target.value))))}/>
        <button onClick={()=>edit({width})}>Толщина, px</button>
      </div>
    </RibbonDropdown>
  </div>;
}
