import { InkSelectionMenu } from './InkSelectionMenu';
import { useShallow } from 'zustand/react/shallow';
import React, { useState, useRef, useEffect } from 'react';
import {
  Ruler,
  ChevronsUpDown,
  Undo2,
  Redo2,
  MousePointer,
  Lasso,
  Eraser,
  PenTool as PenIcon,
  Highlighter as HighlighterIcon,
  Palette,
  Minus,
  ChevronDown,
  Trash2,
  Square,
  Circle,
  ArrowUpRight,
  SplitSquareVertical,
  Hand,
} from 'lucide-react';
import { readPen, useCanvasStore } from '../../store/useCanvasStore';
import { RibbonDropdown } from './RibbonDropdown';

export const RibbonDraw: React.FC = () => {
  const {
    activeTool,
    setActiveTool,
    penColor,
    setPenColor,
    penWidth,
    setHighlighterColor,
    highlighterColor, markerTip, markerOpacity, markerStraight,
    setHighlighterWidth,
    highlighterWidth,
    setPenOptions,
    straighten,
    pressureStrength,
    smoothing,
    setPenWidth,
    eraserSize,
    markerOnly,
    lassoMode,
    setEraserSize,
    quickColors,
    updateQuickColor,
    drawing,
    shapeType,
    setShapeType,
    shapeColor,
    setShapeColor,
    shapeWidth,
    setShapeWidth,
    updateSelectedShapesColor,
    deleteSelectedItems,
    selectedStrokeIds,
    selectedShapeIds,
    selectedTextBlockIds,
    canUndo,
    canRedo,
    undo,
    redo,
    drawWithTouch,
    toggleDrawWithTouch,
  } = useCanvasStore(useShallow(state => ({
    activeTool: state.activeTool,
    setActiveTool: state.setActiveTool,
    penColor: state.penColor,
    setPenColor: state.setPenColor,
    penWidth: state.penWidth,
    setHighlighterColor: state.setHighlighterColor,
    highlighterColor: state.highlighterColor, markerTip: state.markerTip, markerOpacity: state.markerOpacity, markerStraight: state.markerStraight,
    setHighlighterWidth: state.setHighlighterWidth,
    highlighterWidth: state.highlighterWidth,
    setPenOptions: state.setPenOptions,
    straighten: state.straighten,
    pressureStrength: state.pressureStrength,
    smoothing: state.smoothing,
    setPenWidth: state.setPenWidth,
    eraserSize: state.eraserSize,
    markerOnly: state.markerOnly,
    lassoMode: state.lassoMode,
    setEraserSize: state.setEraserSize,
    quickColors: state.quickColors,
    updateQuickColor: state.updateQuickColor,
    drawing: state.drawing,
    shapeType: state.shapeType,
    setShapeType: state.setShapeType,
    shapeColor: state.shapeColor,
    setShapeColor: state.setShapeColor,
    shapeWidth: state.shapeWidth,
    setShapeWidth: state.setShapeWidth,
    updateSelectedShapesColor: state.updateSelectedShapesColor,
    deleteSelectedItems: state.deleteSelectedItems,
    selectedStrokeIds: state.selectedStrokeIds,
    selectedShapeIds: state.selectedShapeIds,
    selectedTextBlockIds: state.selectedTextBlockIds,
    canUndo: state.canUndo,
    canRedo: state.canRedo,
    undo: state.undo,
    redo: state.redo,
    drawWithTouch: state.drawWithTouch,
    toggleDrawWithTouch: state.toggleDrawWithTouch,
  })));

  const [guidesOpen,setGuidesOpen] = useState(false);
  const guideButton = useRef<HTMLButtonElement>(null);
  const recognizeShapes = useCanvasStore(s=>s.recognizeShapes);
  const guide = useCanvasStore(s=>s.guide?.kind);
  const [lassoOpen, setLassoOpen] = useState(false);
  const lassoButton = useRef<HTMLButtonElement>(null);
  const lassoModes = { partial: 'Части линий', objects: 'Целые объекты', rectangle: 'Прямоугольник' } as const;
  const [isEraserMenuOpen, setIsEraserMenuOpen] = useState(false);
  const [isWidthMenuOpen, setIsWidthMenuOpen] = useState(false);
  const [isShapeMenuOpen, setIsShapeMenuOpen] = useState(false);
  const [editingColorIndex, setEditingColorIndex] = useState<number | null>(null);
  const [isTouchDevice, setIsTouchDevice] = useState(false);

  const eraserBtnRef = useRef<HTMLButtonElement>(null);
  const widthBtnRef = useRef<HTMLButtonElement>(null);
  const shapeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const hasTouch = ('maxTouchPoints' in navigator && navigator.maxTouchPoints > 0) || 'ontouchstart' in window;
      setIsTouchDevice(hasTouch);
    }
  }, []);

  const hasSelection =
    selectedStrokeIds.length > 0 ||
    selectedShapeIds.length > 0 ||
    selectedTextBlockIds.length > 0;

  const [pens, setPens] = useState(() => [0, 1, 2].map(i => readPen('notes_pen_' + i)));
  const width = activeTool === 'shape' ? shapeWidth : activeTool === 'highlighter' ? highlighterWidth : penWidth;
  const setWidth = activeTool === 'shape' ? setShapeWidth : activeTool === 'highlighter' ? setHighlighterWidth : setPenWidth;
  const currentColor = activeTool === 'highlighter' ? highlighterColor : activeTool === 'shape' || selectedShapeIds.length > 0 ? shapeColor : penColor;

  const editInkColor = (color: string) => {
    if ((!selectedStrokeIds.length && !selectedShapeIds.length) || selectedTextBlockIds.length) return false;
    useCanvasStore.getState().editSelection({ color });
    return true;
  };

  const handleColorClick = (color: string, index: number) => {
    if (editInkColor(color)) return;
    if (currentColor === color) {
      // Второе нажатие: открываем выбор палитры для замены этого слота
      setEditingColorIndex(index);
    } else {
      if (activeTool === 'highlighter') setHighlighterColor(color);
      else if (activeTool === 'shape' || selectedShapeIds.length > 0) {
        setShapeColor(color);
        updateSelectedShapesColor(color);
      } else {
        setPenColor(color);
        setShapeColor(color); // синхронизируем цвет фигур, чтобы новые фигуры рисовались этим же цветом
        if (selectedShapeIds.length > 0) {
          updateSelectedShapesColor(color);
        }
        if (activeTool !== 'pen') {
          setActiveTool('pen');
        }
      }
      setEditingColorIndex(null);
    }
  };

  return (
    <div className="ribbon-toolbar">
      {/* Группа Истории: Undo / Redo */}
      <div className="toolbar-group">
        <button
          className="tool-btn icon-only"
          onClick={undo}
          disabled={!canUndo}
          title="Отменить (Ctrl+Z)"
        >
          <Undo2 size={16} />
        </button>
        <button
          className="tool-btn icon-only"
          onClick={redo}
          disabled={!canRedo}
          title="Повторить (Ctrl+Y)"
        >
          <Redo2 size={16} />
        </button>
      </div>

      <div className="toolbar-divider" />

      {/* Инструменты выбора */}
      <div className="toolbar-group">
        <button
          className={`tool-btn ${activeTool === 'cursor' ? 'active' : ''}`}
          onClick={() => setActiveTool('cursor')}
          title="Выделение и перемещение"
        >
          <MousePointer size={16} />
          <span className="tool-btn-label">Курсор</span>
        </button>

        <div className="dropdown-wrapper">
          <button ref={lassoButton}
            className={`tool-btn ${activeTool === 'lasso' ? 'active' : ''}`}
            onClick={() => activeTool === 'lasso' ? setLassoOpen(!lassoOpen) : setActiveTool('lasso')}
            title={`Лассо · ${lassoModes[lassoMode]} (повторное нажатие для смены режима)`}
            aria-expanded={lassoOpen}
          >
            {lassoMode === 'rectangle' ? <Square size={16} /> : <Lasso size={16} />}
            <span className="tool-btn-label">Лассо</span>
            <ChevronDown size={11} />
          </button>
          <RibbonDropdown isOpen={lassoOpen} anchorRef={lassoButton} onClose={() => setLassoOpen(false)}>
            {(Object.keys(lassoModes) as (keyof typeof lassoModes)[]).map(mode => (
              <button key={mode} className={`dropdown-item ${lassoMode === mode ? 'active' : ''}`}
                onClick={() => {
                  useCanvasStore.getState().clearSelection();
                  useCanvasStore.setState({ lassoMode: mode });
                  setLassoOpen(false);
                }}>
                {lassoModes[mode]}
              </button>
            ))}
          </RibbonDropdown>
        </div>

        {(activeTool === 'cursor' || activeTool === 'lasso') && !selectedTextBlockIds.length && <InkSelectionMenu />}

        {/* Кнопка "Палец" нужна только на сенсорных экранах (планшеты/телефоны со стилусом) */}
        {isTouchDevice && (
          <button
            className={`tool-btn ${drawWithTouch ? 'active' : ''}`}
            onClick={toggleDrawWithTouch}
            title={
              drawWithTouch
                ? 'Рисование пальцем (включено): 1 палец рисует, 2 пальца — панорамирование и зум'
                : 'Режим стилуса (выключено): 1 палец только двигает холст, рисует только стилус'
            }
          >
            <Hand size={16} />
            <span className="tool-btn-label">Палец</span>
          </button>
        )}

        {/* Ластик с меню (по умолчанию точечный ластик) */}
        <div className="dropdown-wrapper">
          <button
            ref={eraserBtnRef}
            className={`tool-btn ${
              activeTool === 'stroke-eraser' || activeTool === 'point-eraser' ? 'active' : ''
            }`}
            onClick={() => {
              if (activeTool !== 'stroke-eraser' && activeTool !== 'point-eraser') {
                setActiveTool('point-eraser');
              } else {
                setIsEraserMenuOpen(!isEraserMenuOpen);
              }
            }}
            title="Ластик (ПКМ на холсте также включает быстрый ластик)"
          >
            <Eraser size={16} />
            <span className="tool-btn-label">
              {markerOnly ? 'Только маркер' : activeTool === 'stroke-eraser' ? 'Поштриховой' : 'Ластик'}
            </span>
            <ChevronDown size={11} className="chevron" />
          </button>

          <RibbonDropdown
            isOpen={isEraserMenuOpen}
            onClose={() => setIsEraserMenuOpen(false)}
            anchorRef={eraserBtnRef}
            minWidth={242}
          >
            <button
              className={`dropdown-item ${activeTool === 'point-eraser' ? 'active' : ''}`}
              onClick={() => {
                setActiveTool('point-eraser');
                setIsEraserMenuOpen(false);
              }}
            >
              <span>Точечный ластик</span>
            </button>
            <button
              className={`dropdown-item ${activeTool === 'stroke-eraser' ? 'active' : ''}`}
              onClick={() => {
                setActiveTool('stroke-eraser');
                setIsEraserMenuOpen(false);
              }}
            >
              <span>Ластик целых объектов</span>
            </button>
            <label className="dropdown-item">
              <input type="checkbox" checked={markerOnly}
                onChange={e => useCanvasStore.setState({ markerOnly: e.target.checked })} />
              Только маркер (и для ПКМ)
            </label>

            <div style={{ padding: '6px 12px 6px', borderTop: '1px solid var(--hairline)', marginTop: '4px' }}>
              <div style={{ fontSize: '11px', color: 'var(--ink-secondary)', marginBottom: '6px' }}>
                Радиус · {eraserSize} px · Alt + колесо
              </div>
              <div style={{ display: 'flex', gap: '4px' }}>
                {[2, 4, 8, 16, 24, 36, 48].map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`tool-btn icon-only ${eraserSize === s ? 'active' : ''}`}
                    style={{ flex: 1, height: '24px', fontSize: '11px' }}
                    onClick={() => {
                      setEraserSize(s);
                      setIsEraserMenuOpen(false);
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          </RibbonDropdown>
        </div>
      </div>

      <div className="toolbar-divider" />

      {/* Инструменты рисования: Перо и Маркер */}
      <div className="toolbar-group">
        <button
          className={`tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
          onClick={() => setActiveTool('pen')}
          title="Перо для рукописного ввода"
        >
          <PenIcon size={16} style={{ color: activeTool === 'pen' ? penColor : undefined }} />
          <span className="tool-btn-label">Перо</span>
        </button>

        <button
          className={`tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
          onClick={() => activeTool === 'highlighter' ? setIsWidthMenuOpen(true) : setActiveTool('highlighter')}
          title="Маркер (просвечивает через текст и линии)"
        >
          <HighlighterIcon
            size={16}
            style={{ color: activeTool === 'highlighter' ? highlighterColor : undefined }}
          />
          <span className="tool-btn-label">Маркер</span>
        </button>
      </div>

      <div className="toolbar-divider" />

      {/* Быстрая палитра цветов с возможностью замены любого слота */}
      <div className="toolbar-group color-swatches-group">
        {quickColors.map((color, idx) => (
          <div key={idx} className="color-swatch-wrapper" style={{ position: 'relative' }}>
            <button
              className={`color-swatch-btn ${currentColor === color ? 'selected' : ''}`}
              style={{ backgroundColor: color }}
              onClick={() => handleColorClick(color, idx)}
              title={`Цвет ${color} (кликните повторно, чтобы изменить слот)`}
            />
            {editingColorIndex === idx && (
              <input
                type="color"
                value={color}
                autoFocus
                onChange={(e) => {
                  updateQuickColor(idx, e.target.value);
                  if (activeTool === 'highlighter') setHighlighterColor(e.target.value);
                  else if (activeTool === 'shape' || selectedShapeIds.length > 0) {
                    setShapeColor(e.target.value);
                    updateSelectedShapesColor(e.target.value);
                  } else {
                    setPenColor(e.target.value);
                    setShapeColor(e.target.value);
                  }
                }}
                onBlur={() => setEditingColorIndex(null)}
                style={{
                  position: 'absolute',
                  top: '100%',
                  left: 0,
                  width: '32px',
                  height: '32px',
                  zIndex: 100,
                  cursor: 'pointer',
                }}
              />
            )}
          </div>
        ))}

        {/* Кастомный color picker */}
        <label className="color-picker-label" title="Выбрать произвольный цвет">
          <Palette size={16} />
          <input
            type="color"
            value={currentColor}
            onChange={(e) => {
              const val = e.target.value;
              if (editInkColor(val)) return;
              if (activeTool === 'highlighter') setHighlighterColor(val);
              else if (activeTool === 'shape' || selectedShapeIds.length > 0) {
                setShapeColor(val);
                updateSelectedShapesColor(val);
              } else {
                setPenColor(val);
                setShapeColor(val);
                if (activeTool !== 'pen') {
                  setActiveTool('pen');
                }
              }
            }}
            className="hidden-color-input"
          />
        </label>
      </div>

      <div className="toolbar-divider" />

      {/* Свободный выбор толщины линии: ползунок + поле px */}
      <div className="toolbar-group">
        <div className="dropdown-wrapper">
          <button
            ref={widthBtnRef}
            className="tool-btn"
            onClick={() => setIsWidthMenuOpen(!isWidthMenuOpen)}
            title="Толщина линии и настройки пера"
          >
            <Minus size={16} strokeWidth={Math.min(6, Math.max(1.5, width))} />
            <span className="tool-btn-label">{width} px</span>
            <ChevronDown size={11} className="chevron" />
          </button>

          <RibbonDropdown
            isOpen={isWidthMenuOpen}
            onClose={() => setIsWidthMenuOpen(false)}
            anchorRef={widthBtnRef}
            className="width-slider-menu"
            minWidth={260}
            style={{ padding: '12px', width: 260, maxHeight: '65dvh', overflowY: 'auto' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                {activeTool === 'shape' ? 'Толщина фигуры:' : 'Толщина линии:'}
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <input
                  type="number"
                  min="0.5"
                  max="50" step="0.1"
                  value={width}
                  onChange={(e) => {
                    const val = Math.max(.5, Math.min(50, Number(e.target.value) || .5));
                    setWidth(val);
                  }}
                  style={{
                    width: '60px',
                    padding: '2px 4px',
                    border: '1px solid var(--color-border)',
                    borderRadius: '4px',
                    fontSize: '12px',
                    textAlign: 'center',
                    background: 'var(--color-bg-primary)',
                    color: 'var(--color-text-primary)',
                  }}
                />
                <span style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>px</span>
              </div>
            </div>

            {/* Ползунок */}
            <input
              type="range"
              min="0.5"
              max="50"
              step="0.1"
              value={width}
              onChange={(e) => {
                const val = Number(e.target.value);
                setWidth(val);
              }}
              style={{ width: '100%', cursor: 'pointer', margin: '6px 0 10px 0' }}
            />

            {/* Превью линии реальной толщины */}
            <div
              style={{
                height: '32px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--color-bg-secondary)',
                borderRadius: '6px',
                padding: '0 8px',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: `${Math.min(28, width)}px`,
                  width: '100%',
                  backgroundColor: currentColor,
                  borderRadius: `${(width) / 2}px`,
                }}
              />
            </div>

            {/* Быстрые пресеты */}
            <div style={{ display: 'flex', gap: '6px', marginTop: '10px' }}>
              {(activeTool === 'highlighter' ? [4, 8, 12, 16, 20, 30] : [.5, 1, 1.5, 2, 3, 5]).map((w) => (
                <button
                  key={w}
                  className={`tool-btn icon-only ${(width) === w ? 'active' : ''}`}
                  style={{ flex: 1, height: '24px', fontSize: '11px' }}
                  onClick={() => {
                    setWidth(w);
                    setIsWidthMenuOpen(false);
                  }}
                >
                  {w}
                </button>
              ))}
            </div>
            {activeTool === 'highlighter' && (
              <div style={{display:'grid',gap:10,fontSize:12,marginTop:12}}>
                <label>Непрозрачность · {Math.round(markerOpacity*100)}%
                  <input style={{width:'100%'}} type="range" min="10" max="90" value={Math.round(markerOpacity*100)}
                    onChange={e=>useCanvasStore.setState({markerOpacity:Number(e.target.value)/100})}/>
                </label>
                <label><input type="checkbox" checked={markerTip==='flat'} onChange={e=>useCanvasStore.setState({markerTip:e.target.checked?'flat':'round'})}/> Плоский наконечник</label>
                <label><input type="checkbox" checked={markerStraight} onChange={e=>useCanvasStore.setState({markerStraight:e.target.checked})}/> Прямая линия</label>
              </div>
            )}
            {activeTool === 'pen' && (
              <div style={{ display: 'grid', gap: 10, marginTop: 14, fontSize: 12 }}>
                <label>Сглаживание · {smoothing}%
                  <input style={{ width: '100%' }} type="range" min="0" max="100" value={smoothing}
                    onChange={e => setPenOptions({ smoothing: Number(e.target.value) })} />
                </label>
                <label>Нажим стилуса · {pressureStrength ? Math.round(pressureStrength * 100) + '%' : 'выкл.'}
                  <input style={{ width: '100%' }} type="range" min="0" max="100" value={Math.round(pressureStrength * 100)}
                    onChange={e => setPenOptions({ pressureStrength: Number(e.target.value) / 100 })} />
                </label>
                <label><input type="checkbox" checked={straighten}
                  onChange={e => setPenOptions({ straighten: e.target.checked })} /> Выпрямлять при удержании (0,5 с)</label>
                <label><input type="checkbox" checked={recognizeShapes} onChange={e=>{
                  useCanvasStore.setState({recognizeShapes:e.target.checked});
                  try {localStorage.setItem('notes_recognize',String(e.target.checked));} catch { /* session only */ }
                }}/> Распознавать фигуры при удержании</label>
                <strong>Мои перья</strong>
                {pens.map((pen, i) => (
                  <div key={i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <button className="tool-btn" disabled={!pen} onClick={() => {
                      if (pen) setPenOptions(pen);
                      setIsWidthMenuOpen(false);
                    }}>
                      <PenIcon size={15} color={pen?.penColor} />
                      {pen ? pen.penWidth + ' px' : 'Пусто'}
                    </button>
                    <button className="tool-btn" onClick={() => {
                      const next = { penWidth, penColor, smoothing, pressureStrength, straighten };
                      setPens(pens.map((p, index) => i === index ? next : p));
                      try { localStorage.setItem('notes_pen_' + i, JSON.stringify(next)); } catch { /* session only */ }
                    }}>{pen ? 'Заменить' : 'Сохранить'}</button>
                  </div>
                ))}
              </div>
            )}
          </RibbonDropdown>
        </div>
      </div>

      <div className="toolbar-divider" />

      {/* Фигуры */}
      <div className="toolbar-group">
        <div className="dropdown-wrapper">
          <button
            ref={shapeBtnRef}
            className={`tool-btn ${activeTool === 'shape' ? 'active' : ''}`}
            onClick={() => {
              if (activeTool !== 'shape') setActiveTool('shape');
              else setIsShapeMenuOpen(!isShapeMenuOpen);
            }}
            title="Фигуры (линия, стрелка, прямоугольник, эллипс, оси)"
          >
            <span style={{ display: 'inline-flex', color: shapeColor }}>
              {['polygon','triangle','right-triangle','arc','curve','polyline'].includes(shapeType) && <PenIcon size={16}/>}
              {shapeType === 'rect' && <Square size={16} />}
              {shapeType === 'ellipse' && <Circle size={16} />}
              {shapeType === 'line' && <Minus size={16} />}
              {shapeType === 'arrow' && <ArrowUpRight size={16} />}
              {shapeType === 'axis' && <SplitSquareVertical size={16} />}
            </span>
            <span className="tool-btn-label">Фигуры</span>
            <ChevronDown size={11} className="chevron" />
          </button>

          <RibbonDropdown
            isOpen={isShapeMenuOpen}
            onClose={() => setIsShapeMenuOpen(false)}
            anchorRef={shapeBtnRef}
            minWidth={266}
            style={{maxHeight:'68dvh',overflowY:'auto',width:266}}
          >
            <button
              className={`dropdown-item ${shapeType === 'line' ? 'active' : ''}`}
              onClick={() => {
                setShapeType('line');
                setActiveTool('shape');
                setIsShapeMenuOpen(false);
              }}
            >
              <Minus size={15} />
              <span>Прямая линия</span>
            </button>
            <button
              className={`dropdown-item ${shapeType === 'arrow' ? 'active' : ''}`}
              onClick={() => {
                setShapeType('arrow');
                setActiveTool('shape');
                setIsShapeMenuOpen(false);
              }}
            >
              <ArrowUpRight size={15} />
              <span>Стрелка</span>
            </button>
            <button
              className={`dropdown-item ${shapeType === 'rect' ? 'active' : ''}`}
              onClick={() => {
                setShapeType('rect');
                setActiveTool('shape');
                setIsShapeMenuOpen(false);
              }}
            >
              <Square size={15} />
              <span>Прямоугольник</span>
            </button>
            <button
              className={`dropdown-item ${shapeType === 'ellipse' ? 'active' : ''}`}
              onClick={() => {
                setShapeType('ellipse');
                setActiveTool('shape');
                setIsShapeMenuOpen(false);
              }}
            >
              <Circle size={15} />
              <span>Эллипс</span>
            </button>
            <button
              className={`dropdown-item ${shapeType === 'axis' ? 'active' : ''}`}
              onClick={() => {
                setShapeType('axis');
                setActiveTool('shape');
                setIsShapeMenuOpen(false);
              }}
            >
              <SplitSquareVertical size={15} />
              <span>Оси X/Y (4 четверти)</span>
            </button>

            <div className="ink-controls">
              {([['triangle','Треугольник'],['right-triangle','Прямоугольный △'],['polygon','Многоугольник'],
                ['polyline','По точкам'],['arc','Дуга'],['curve','Кривая']] as const).map(([type,title])=>(
                <button key={type} aria-pressed={shapeType===type} onClick={()=>{
                  setShapeType(type);setActiveTool('shape');setIsShapeMenuOpen(false);
                }}>{title}</button>
              ))}
              {shapeType==='polygon' && <label style={{gridColumn:'1/-1'}}>Сторон
                <input type="number" min={3} max={24} value={drawing.sides}
                  onChange={e=>useCanvasStore.setState({drawing:{...drawing,sides:Math.max(3,Math.min(24,Math.round(+e.target.value)))}})}/>
              </label>}
              {shapeType==='curve' && <label style={{gridColumn:'1/-1'}}>Изгиб
                <input type="range" min={-2} max={2} step={.1} value={drawing.bend}
                  onChange={e=>useCanvasStore.setState({drawing:{...drawing,bend:+e.target.value}})}/>
              </label>}
              {([['snapGrid','По сетке'],['snapEnds','К точкам'],['angle','Как Shift'],['dashed','Пунктир'],
                ['filled','Заливка'],['round','Скруглить ▢'],['doubleArrow','Стрелка ↔'],['ticks','Деления осей']] as const).map(([key,title])=>(
                  <label key={key}><input type="checkbox" checked={drawing[key]}
                    onChange={e=>useCanvasStore.setState({drawing:{...drawing,[key]:e.target.checked}})}/>{title}</label>
                ))}
            </div>

            {/* Быстрый выбор цвета фигуры прямо в меню */}
            <div style={{ padding: '8px 12px 6px', borderTop: '1px solid var(--hairline)', marginTop: '4px' }}>
              <div style={{ fontSize: '11px', color: 'var(--ink-secondary)', marginBottom: '6px', fontWeight: 600 }}>
                Цвет фигуры:
              </div>
              <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                {quickColors.map((color, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`color-swatch-btn ${shapeColor === color ? 'selected' : ''}`}
                    style={{ backgroundColor: color, width: '22px', height: '22px', borderRadius: '50%' }}
                    onClick={() => {
                      setShapeColor(color);
                      updateSelectedShapesColor(color);
                    }}
                    title={`Цвет ${color}`}
                  />
                ))}
                <label className="color-picker-label" style={{ marginLeft: '4px', width: '22px', height: '22px' }} title="Выбрать свой цвет для фигур">
                  <Palette size={14} />
                  <input
                    type="color"
                    value={shapeColor}
                    onChange={(e) => {
                      setShapeColor(e.target.value);
                      updateSelectedShapesColor(e.target.value);
                    }}
                    className="hidden-color-input"
                  />
                </label>
              </div>
            </div>
          </RibbonDropdown>
        </div>

        <button className={`tool-btn ${activeTool==='space'?'active':''}`} title="Добавить место между записями"
          onClick={()=>setActiveTool('space')}><ChevronsUpDown size={16}/><span className="tool-btn-label">Место</span></button>

        <div className="dropdown-wrapper">
          <button ref={guideButton} className={`tool-btn ${guide||activeTool==='laser'?'active':''}`} title="Линейка, транспортир, циркуль"
            onClick={()=>setGuidesOpen(!guidesOpen)}><Ruler size={16}/><span className="tool-btn-label">{activeTool==='laser'?'Лазер':'Чертёж'}</span><ChevronDown size={11}/></button>
          <RibbonDropdown anchorRef={guideButton} isOpen={guidesOpen} onClose={()=>setGuidesOpen(false)}>
            <button className="dropdown-item" onClick={()=>{setActiveTool('laser');setGuidesOpen(false);}}>Лазерная указка</button>
            {([['ruler','Линейка'],['protractor','Транспортир'],['compass','Циркуль']] as const).map(([kind,label])=>
              <button key={kind} className="dropdown-item" onClick={()=>{
                const {camera}=useCanvasStore.getState();
                setActiveTool('pen');
                useCanvasStore.setState({guide:{kind,x:camera.x,y:camera.y,radius:Math.round(120/camera.zoom),
                  rotation:0,degrees:kind==='compass'?360:60}});
                setGuidesOpen(false);
              }}>{label}</button>)}
          </RibbonDropdown>
        </div>

        {/* Кнопка удаления выделенного */}
        {hasSelection && (
          <button
            className="tool-btn danger"
            onClick={deleteSelectedItems}
            title="Удалить выделенные элементы (Del)"
          >
            <Trash2 size={16} />
            <span className="tool-btn-label">Удалить</span>
          </button>
        )}
      </div>
    </div>
  );
};
