import { useShallow } from 'zustand/react/shallow';
import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { FrameTask } from '../../canvas/engine/FrameTask';
import { appendOnlyItem, ContentSnapshot, itemTime } from '../../canvas/engine/contentUpdates';
import { registerCanvasPageLeave, useCanvasStore } from '../../store/useCanvasStore';
import { Viewport } from '../../canvas/engine/Viewport';
import { BackgroundLayer } from './BackgroundLayer';
import { TextOverlay } from '../text/TextOverlay';
import { drawStrokeToCanvas } from '../../canvas/stroke/freehand';
import { drawShapeToCanvas, snapShapeEndPoint, computeShapeBounds, isShapeHitByEraser } from '../../canvas/stroke/shapes';
import { smoothPen, canStraighten } from '../../canvas/stroke/pen';
import { simplifyDouglasPeucker } from '../../canvas/stroke/simplify';
import { erasePointsFromStroke } from '../../canvas/stroke/eraser';
import { Point, Stroke, ShapeObject, ViewportSize, Camera } from '../../types/canvas';
import { SpatialItem } from '../../canvas/engine/SpatialIndex';
import { TextBlock } from '../../types/textblock';
import { globalCommandStack } from '../../canvas/history/CommandStack';
import { useUiStore } from '../../store/useUiStore';
import { useShortcutsStore, MouseChordType } from '../../store/useShortcutsStore';
import { GestureManager } from '../../canvas/input/GestureManager';
import { assetManager } from '../../services/assets/assetManager';
import { imageHTML } from '../../services/assets/imageHTML';

export const InfiniteCanvas: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const selectionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const contentSnapshotRef = useRef<ContentSnapshot | null>(null);
  const contentFrame = useMemo(() => new FrameTask(), []);
  const cursorFrame = useMemo(() => new FrameTask(), []);
  const previewFrame = useMemo(() => new FrameTask(), []);
  useEffect(() => () => {
    contentFrame.cancel();
    cursorFrame.cancel();
    clearTimeout(straightTimer.current);
    previewFrame.cancel();
  }, [contentFrame, cursorFrame, previewFrame]);

  const {
    activeTool,
    penColor,
    penWidth,
    penCursorStyle,
    rightClickAction,
    eraserSize,
    highlighterColor,
    highlighterWidth,
    shapeType,
    shapeColor,
    shapeWidth,
    camera,
    setCamera,
    drawWithTouch,
    background,
    currentPageId,
    strokes,
    shapes,
    textBlocks,
    textBlockHeights,
    addStroke,
    deleteStrokesSilent,
    replaceStrokesSilent,
    addShape,
    deleteShapesSilent,
    spatialIndex,
    selectedStrokeIds,
    selectedShapeIds,
    selectedTextBlockIds,
    setSelection,
    clearSelection,
    moveSelectedItems,
    commitMoveItems,
    addTextBlock,
  } = useCanvasStore(useShallow(state => ({
    activeTool: state.activeTool,
    penColor: state.penColor,
    penWidth: state.penWidth,
    penCursorStyle: state.penCursorStyle,
    rightClickAction: state.rightClickAction,
    eraserSize: state.eraserSize,
    highlighterColor: state.highlighterColor,
    highlighterWidth: state.highlighterWidth,
    shapeType: state.shapeType,
    shapeColor: state.shapeColor,
    shapeWidth: state.shapeWidth,
    camera: state.camera,
    setCamera: state.setCamera,
    drawWithTouch: state.drawWithTouch,
    background: state.background,
    currentPageId: state.currentPageId,
    strokes: state.strokes,
    shapes: state.shapes,
    textBlocks: state.textBlocks,
    textBlockHeights: state.textBlockHeights,
    addStroke: state.addStroke,
    deleteStrokesSilent: state.deleteStrokesSilent,
    replaceStrokesSilent: state.replaceStrokesSilent,
    addShape: state.addShape,
    deleteShapesSilent: state.deleteShapesSilent,
    spatialIndex: state.spatialIndex,
    selectedStrokeIds: state.selectedStrokeIds,
    selectedShapeIds: state.selectedShapeIds,
    selectedTextBlockIds: state.selectedTextBlockIds,
    setSelection: state.setSelection,
    clearSelection: state.clearSelection,
    moveSelectedItems: state.moveSelectedItems,
    commitMoveItems: state.commitMoveItems,
    addTextBlock: state.addTextBlock,
  })));

  const { isSidebarOpen, isZenMode } = useUiStore();

  const [viewportSize, setViewportSize] = useState<ViewportSize>({
    w: window.innerWidth,
    h: window.innerHeight,
  });
  const [dpr, setDpr] = useState(window.devicePixelRatio || 1);
  React.useLayoutEffect(() => {
    useCanvasStore.getState().setTextViewportWidth(viewportSize.w);
  }, [viewportSize.w]);

  // Состояние активного рисования
  const isPointerDownRef = useRef(false);
  const isRightClickEraserRef = useRef(false);
  const straightTimer = useRef<ReturnType<typeof setTimeout>>();
  const straight = useRef(false);
  const penPressure = useRef(0);
  const strokePointsRef = useRef<Point[]>([]);
  const strokeBoundsRef = useRef(Viewport.computeBounds([]));
  const shapeAnchorRef = useRef<Point | null>(null);
  const lassoPointsRef = useRef<Point[]>([]);
  const panStartRef = useRef<{ clientX: number; clientY: number; camX: number; camY: number } | null>(null);
  const isSpacePressedRef = useRef(false);
  const moveDragStartRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const dragInitialSnapshotRef = useRef<{
    strokes: Stroke[];
    shapes: ShapeObject[];
    textBlocks: TextBlock[];
  } | null>(null);
  const eraserInitialStrokesRef = useRef<Stroke[] | null>(null);
  const eraserInitialShapesRef = useRef<ShapeObject[] | null>(null);
  const cursorWorldPosRef = useRef<{ x: number; y: number } | null>(null);
  const cursorScreenPosRef = useRef<{ x: number; y: number } | null>(null);
  const isMouseChordActiveRef = useRef(false);
  const lastMouseChordTimeRef = useRef(0);
  const handleSinglePointerUpRef = useRef<((e: React.PointerEvent | PointerEvent) => void) | null>(null);
  const cancelActiveStrokeRef = useRef<(() => void) | null>(null);
  const lastPointerEventRef = useRef<React.PointerEvent | PointerEvent | null>(null);

  // Сброс временных инлайн-стилей курсора при смене инструмента
  useEffect(() => {
    if (containerRef.current && containerRef.current.style.cursor) {
      containerRef.current.style.cursor = '';
    }
  }, [activeTool]);

  // Динамический Resize listener: реагирует на окно и ResizeObserver контейнера
  useEffect(() => {
    const updateSize = () => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          setViewportSize(previous => {
            const w = Math.round(rect.width), h = Math.round(rect.height);
            return previous.w === w && previous.h === h ? previous : { w, h };
          });
        }
      }
      setDpr(window.devicePixelRatio || 1);
    };

    updateSize();
    window.addEventListener('resize', updateSize);

    let ro: ResizeObserver | null = null;
    if (containerRef.current && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          if (width > 0 && height > 0) {
            setViewportSize(previous => {
            const w = Math.round(width), h = Math.round(height);
            return previous.w === w && previous.h === h ? previous : { w, h };
          });
          }
        }
      });
      ro.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener('resize', updateSize);
      if (ro) ro.disconnect();
    };
  }, []);

  // Мгновенный пересчет размера при сворачивании/разворачивании сайдбара и переключении Zen-режима
  useEffect(() => {
    const timer = setTimeout(() => {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          setViewportSize(previous => {
            const w = Math.round(rect.width), h = Math.round(rect.height);
            return previous.w === w && previous.h === h ? previous : { w, h };
          });
        }
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [isSidebarOpen, isZenMode]);

  // Обработчик вставки изображения на холст в заданной точке
  const handleInsertImageAtPosition = useCallback(
    async (file: File, screenPoint?: { x: number; y: number }) => {
      if (!currentPageId) return;

      // 1. Сохранение изображения в IndexedDB
      const savedAsset = await assetManager.saveAsset(
        file,
        currentPageId,
        file.name
      ).catch(error => { alert(error.message); return null; });
      if (!savedAsset || useCanvasStore.getState().currentPageId !== currentPageId) return;
      const { width: imgW } = savedAsset;

      // 2. Рассчитываем координаты вставки
      let worldPos: { x: number; y: number };
      const currentCamera = useCanvasStore.getState().camera;
      const targetScreen = screenPoint || cursorScreenPosRef.current;
      if (targetScreen) {
        worldPos = Viewport.screenToWorld(targetScreen, currentCamera, viewportSize);
      } else {
        worldPos = { x: currentCamera.x - 220, y: currentCamera.y - 150 };
      }

      const initialWidth = Math.min(Math.max(imgW || 440, 240), 680);
      const newId = `tb-${Date.now()}`;
      const newBlock: TextBlock = {
        id: newId,
        pageId: currentPageId,
        x: Math.round(worldPos.x),
        y: Math.round(worldPos.y),
        width: initialWidth,
        contentHTML: imageHTML(savedAsset, file.name),
        zIndex: 10 + useCanvasStore.getState().textBlocks.length,
      };

      // addTextBlock already records one undoable command.
      useCanvasStore.getState().addTextBlock(newBlock);
      useCanvasStore.getState().setSelection([], [], [newId]);
    },
    [currentPageId, viewportSize]
  );

  const handleInsertImageAtPositionRef = useRef(handleInsertImageAtPosition);
  handleInsertImageAtPositionRef.current = handleInsertImageAtPosition;

  // Горячие клавиши (Space для Pan, Ctrl+Z для Undo, Del для удаления, Ctrl+V для вставки)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || (e.target as HTMLElement).isContentEditable) {
        return;
      }

      // Проверяем кастомизированные сочетания через useShortcutsStore
      const action = useShortcutsStore.getState().getActionByKeyEvent(e);

      if (action === 'pan_hold' || (e.code === 'Space' && !e.repeat)) {
        isSpacePressedRef.current = true;
        if (containerRef.current) containerRef.current.style.cursor = 'grab';
      }

      if (action === 'undo') {
        e.preventDefault();
        globalCommandStack.undo();
        return;
      }

      if (action === 'redo') {
        e.preventDefault();
        globalCommandStack.redo();
        return;
      }

      if (action === 'delete_selected') {
        e.preventDefault();
        useCanvasStore.getState().deleteSelectedItems();
        return;
      }

      if (action === 'clear_selection') {
        useCanvasStore.getState().clearSelection();
        return;
      }

      if (action === 'tool_pen') {
        e.preventDefault();
        useCanvasStore.getState().setActiveTool('pen');
        return;
      }

      if (action === 'tool_highlighter') {
        e.preventDefault();
        useCanvasStore.getState().setActiveTool('highlighter');
        return;
      }

      if (action === 'tool_eraser') {
        e.preventDefault();
        useCanvasStore.getState().setActiveTool('point-eraser');
        return;
      }

      if (action === 'tool_cursor') {
        e.preventDefault();
        useCanvasStore.getState().setActiveTool('cursor');
        return;
      }

      if (action === 'tool_lasso') {
        e.preventDefault();
        useCanvasStore.getState().setActiveTool('lasso');
        return;
      }

      if (action === 'search') {
        e.preventDefault();
        useUiStore.getState().setSearchOpen(true);
        return;
      }

      if (action === 'zen_mode') {
        e.preventDefault();
        useUiStore.getState().toggleZenMode();
        return;
      }

      // Резервный fallback для гарантированной надежности стандартных клавиш
      const isZ = e.code === 'KeyZ' || e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'я';
      const isY = e.code === 'KeyY' || e.key.toLowerCase() === 'y' || e.key.toLowerCase() === 'н';

      if ((e.ctrlKey || e.metaKey) && isZ) {
        e.preventDefault();
        if (e.shiftKey) {
          globalCommandStack.redo();
        } else {
          globalCommandStack.undo();
        }
      } else if ((e.ctrlKey || e.metaKey) && isY) {
        e.preventDefault();
        globalCommandStack.redo();
      }

      if (e.key === 'Escape') {
        useCanvasStore.getState().clearSelection();
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        useCanvasStore.getState().deleteSelectedItems();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        isSpacePressedRef.current = false;
        if (containerRef.current) containerRef.current.style.cursor = '';
      }
    };

    const handleGlobalPaste = async (e: ClipboardEvent) => {
      // Если фокус в input, textarea или contenteditable, не перехватываем
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable ||
        target?.closest('.text-block-content')
      ) {
        return;
      }

      const items = e.clipboardData?.items;
      const files = e.clipboardData?.files;
      let imageFile: File | null = null;

      if (items) {
        for (let i = 0; i < items.length; i++) {
          if (items[i].type.startsWith('image/')) {
            imageFile = items[i].getAsFile();
            break;
          }
        }
      }
      if (!imageFile && files && files.length > 0) {
        for (let i = 0; i < files.length; i++) {
          if (files[i].type.startsWith('image/')) {
            imageFile = files[i];
            break;
          }
        }
      }

      if (imageFile) {
        e.preventDefault();
        e.stopPropagation();
        await handleInsertImageAtPositionRef.current?.(imageFile);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('paste', handleGlobalPaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('paste', handleGlobalPaste);
    };
  }, []);

  // Отрисовка постоянного слоя (content-canvas)
  const renderContentLayer = useCallback(() => {
    const canvas = contentCanvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const next = { camera, viewportSize, dpr, strokes, shapes };
    const added = appendOnlyItem(contentSnapshotRef.current, next);
    if (added) {
      Viewport.applyTransform(ctx, camera, viewportSize, dpr);
      if ('tool' in added) drawStrokeToCanvas(ctx, added);
      else drawShapeToCanvas(ctx, added);
      contentSnapshotRef.current = { ...next, latestTime: itemTime(added) };
      return;
    }
    contentSnapshotRef.current = null;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    Viewport.applyTransform(ctx, camera, viewportSize, dpr);

    // 2.1 Frustum Culling: запрашиваем только видимые элементы (+20% буфер)
    const visibleBounds = Viewport.getVisibleWorldBounds(camera, viewportSize, 0.2);
    const visibleCandidates = spatialIndex.query(visibleBounds);

    // 2.3 Согласованный Z-порядок:
    // 1. Маркеры всегда рисуются первыми в режиме multiply
    // 2. Все остальные элементы (штрихи и фигуры) упорядочиваются по времени создания,
    //    чтобы надписи ручкой поверх фигур не скрывались под ними
    const getItemTime = (item: SpatialItem): number => {
      if ('createdAt' in item && typeof item.createdAt === 'number') {
        return item.createdAt;
      }
      return parseInt(item.id.replace('shape-', ''), 10) || 0;
    };

    const highlighters: Stroke[] = [];
    const mainElements: SpatialItem[] = [];

    for (const item of visibleCandidates) {
      if ('tool' in item && item.tool === 'highlighter') {
        highlighters.push(item);
      } else {
        mainElements.push(item);
      }
    }

    highlighters.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    mainElements.sort((a, b) => getItemTime(a) - getItemTime(b));

    // Отрисовка маркеров
    for (const s of highlighters) {
      drawStrokeToCanvas(ctx, s);
    }

    // Отрисовка перьевых штрихов и фигур в правильном Z-порядке
    for (const item of mainElements) {
      if ('tool' in item) {
        drawStrokeToCanvas(ctx, item);
      } else {
        drawShapeToCanvas(ctx, item);
      }
    }
    contentSnapshotRef.current = {
      ...next,
      latestTime: [...strokes, ...shapes].reduce((time, item) => Math.max(time, itemTime(item)), -Infinity),
    };
  }, [camera, viewportSize, dpr, strokes, shapes, spatialIndex]);

  // Запуск перерисовки content-canvas при изменении штрихов/камеры
  useEffect(() => {
    contentFrame.request(renderContentLayer);
  }, [contentFrame, renderContentLayer]);

  const strokeMap = useMemo(() => new Map(strokes.map(stroke => [stroke.id, stroke])), [strokes]);
  const shapeMap = useMemo(() => new Map(shapes.map(shape => [shape.id, shape])), [shapes]);
  const tbMap = useMemo(() => new Map(textBlocks.map(block => [block.id, block])), [textBlocks]);
  // Находим общий bounding box для выделенных элементов
  const selectionBounds = useMemo((): { minX: number; minY: number; maxX: number; maxY: number } | null => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const id of selectedStrokeIds) {
      const s = strokeMap.get(id);
      if (s) {
        minX = Math.min(minX, s.bounds.minX);
        minY = Math.min(minY, s.bounds.minY);
        maxX = Math.max(maxX, s.bounds.maxX);
        maxY = Math.max(maxY, s.bounds.maxY);
      }
    }

    for (const id of selectedShapeIds) {
      const sh = shapeMap.get(id);
      if (sh) {
        minX = Math.min(minX, sh.bounds.minX);
        minY = Math.min(minY, sh.bounds.minY);
        maxX = Math.max(maxX, sh.bounds.maxX);
        maxY = Math.max(maxY, sh.bounds.maxY);
      }
    }

    for (const id of selectedTextBlockIds) {
      const tb = tbMap.get(id);
      if (tb) {
        const h = textBlockHeights[tb.id] || tb.height || 60;
        minX = Math.min(minX, tb.x);
        minY = Math.min(minY, tb.y);
        maxX = Math.max(maxX, tb.x + tb.width);
        maxY = Math.max(maxY, tb.y + h);
      }
    }

    if (minX === Infinity) return null;
    return { minX, minY, maxX, maxY };
  }, [selectedStrokeIds, selectedShapeIds, selectedTextBlockIds, strokeMap, shapeMap, tbMap, textBlockHeights]);

  const computeSelectionBounds = useCallback(() => selectionBounds, [selectionBounds]);

  // Поиск элемента под курсором (для клика)
  const findItemAtPoint = useCallback((worldPos: { x: number; y: number }): Stroke | ShapeObject | null => {
    const hitRadius = 14 / camera.zoom;
    const searchRange = {
      minX: worldPos.x - hitRadius,
      minY: worldPos.y - hitRadius,
      maxX: worldPos.x + hitRadius,
      maxY: worldPos.y + hitRadius,
    };
    const candidates = spatialIndex.query(searchRange);
    for (let i = candidates.length - 1; i >= 0; i--) {
      const item = candidates[i];
      if ('points' in item) {
        for (const p of item.points) {
          if (Math.hypot(p.x - worldPos.x, p.y - worldPos.y) <= hitRadius + item.baseWidth / 2) {
            return item;
          }
        }
      } else if ('type' in item) {
        const bounds = item.bounds;
        if (
          worldPos.x >= bounds.minX - hitRadius &&
          worldPos.x <= bounds.maxX + hitRadius &&
          worldPos.y >= bounds.minY - hitRadius &&
          worldPos.y <= bounds.maxY + hitRadius
        ) {
          return item;
        }
      }
    }
    return null;
  }, [camera.zoom, spatialIndex]);

  // Отрисовка слоя выделения и кружка ластика
  const drawSelectionAndCursorLayer = useCallback(() => {
    const canvas = selectionCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    Viewport.applyTransform(ctx, camera, viewportSize, dpr);

    // 1. Выделение линий (подсветка самой линии непосредственно вдоль штриха)
    if (selectedStrokeIds.length > 0) {
      ctx.save();
      for (const id of selectedStrokeIds) {
        const stroke = strokeMap.get(id);
        if (!stroke || stroke.points.length < 2) continue;

        // Внешнее акцентное свечение вдоль штриха
        ctx.strokeStyle = 'rgba(119, 25, 170, 0.45)';
        ctx.lineWidth = stroke.baseWidth + 8 / camera.zoom;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([]);
        ctx.beginPath();
        for (let i = 0; i < stroke.points.length; i++) {
          const pt = stroke.points[i];
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();

        // Внутренний аккуратный пунктирный контур
        ctx.strokeStyle = '#7719aa';
        ctx.lineWidth = Math.max(1.2 / camera.zoom, 1);
        ctx.setLineDash([4 / camera.zoom, 4 / camera.zoom]);
        ctx.beginPath();
        for (let i = 0; i < stroke.points.length; i++) {
          const pt = stroke.points[i];
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Рамка выделения (для фигур или смешанных элементов, не захламляя одиночные линии)
    const hasNonStrokeSelection = selectedShapeIds.length > 0 || selectedTextBlockIds.length > 0;
    if (hasNonStrokeSelection) {
      const bounds = computeSelectionBounds();
      if (bounds) {
        const { minX, minY, maxX, maxY } = bounds;
        const pad = 8;
        ctx.save();
        ctx.strokeStyle = '#7719aa';
        ctx.lineWidth = 1.5 / camera.zoom;
        ctx.setLineDash([5 / camera.zoom, 5 / camera.zoom]);
        ctx.strokeRect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);

        // Ручки по углам
        const handleSize = 7 / camera.zoom;
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#7719aa';
        ctx.setLineDash([]);
        const corners = [
          [minX - pad, minY - pad],
          [maxX + pad, minY - pad],
          [minX - pad, maxY + pad],
          [maxX + pad, maxY + pad],
        ];
        for (const [cx, cy] of corners) {
          ctx.fillRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
          ctx.strokeRect(cx - handleSize / 2, cy - handleSize / 2, handleSize, handleSize);
        }
        ctx.restore();
      }
    }

    // Динамический расчет актуальной позиции курсора для предотвращения залипания при скролле
    const activeCursorWorldPos = cursorScreenPosRef.current
      ? Viewport.screenToWorld(cursorScreenPosRef.current, camera, viewportSize)
      : cursorWorldPosRef.current;

    // 3. Кружок ластика под курсором (включая ПКМ ластик)
    if (
      (activeTool === 'point-eraser' || activeTool === 'stroke-eraser' || isRightClickEraserRef.current) &&
      activeCursorWorldPos
    ) {
      const radius = (eraserSize || 16) / camera.zoom;
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5 / camera.zoom;
      ctx.beginPath();
      ctx.arc(activeCursorWorldPos.x, activeCursorWorldPos.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 4. Кружок/точка-индикатор пера (если выбран стиль 'circle')
    if (
      (activeTool === 'pen' || activeTool === 'highlighter') &&
      penCursorStyle === 'circle' &&
      activeCursorWorldPos
    ) {
      const radius = (activeTool === 'pen' ? penWidth : highlighterWidth) / 2;
      ctx.save();
      ctx.strokeStyle = activeTool === 'pen' ? penColor : 'rgba(234, 179, 8, 0.85)';
      ctx.fillStyle = activeTool === 'pen' ? penColor : 'rgba(234, 179, 8, 0.85)';
      ctx.lineWidth = 1.2 / camera.zoom;
      ctx.beginPath();
      ctx.arc(activeCursorWorldPos.x, activeCursorWorldPos.y, Math.max(3, radius), 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(activeCursorWorldPos.x, activeCursorWorldPos.y, 1.2 / camera.zoom, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }, [
    computeSelectionBounds,
    strokeMap,
    activeTool,
    camera,
    viewportSize,
    dpr,
    penCursorStyle,
    selectedStrokeIds,
    selectedShapeIds,
    selectedTextBlockIds,
    penWidth,
    penColor,
    highlighterWidth,
  ]);

  const selectionDrawRef = useRef(drawSelectionAndCursorLayer);
  selectionDrawRef.current = drawSelectionAndCursorLayer;
  const renderSelectionAndCursorLayer = useCallback(() => {
    cursorFrame.request(() => selectionDrawRef.current());
  }, [cursorFrame]);

  useEffect(() => {
    renderSelectionAndCursorLayer();
  }, [renderSelectionAndCursorLayer, drawSelectionAndCursorLayer]);

  const triggerMouseChordUndo = useCallback((e: React.MouseEvent | MouseEvent | React.PointerEvent) => {
    clearTimeout(straightTimer.current);
    previewFrame.cancel();
    e.preventDefault();
    e.stopPropagation();

    // Сбрасываем Pointer Capture
    if (containerRef.current) {
      try {
        if ('pointerId' in e && typeof e.pointerId === 'number') {
          if (containerRef.current.hasPointerCapture?.(e.pointerId)) {
            containerRef.current.releasePointerCapture(e.pointerId);
          }
        }
        if (containerRef.current.hasPointerCapture?.(1)) {
          containerRef.current.releasePointerCapture(1);
        }
      } catch {}
    }

    strokePointsRef.current = [];
    shapeAnchorRef.current = null;
    lassoPointsRef.current = [];
    const activeCanvas = activeCanvasRef.current;
    if (activeCanvas) {
      const ctx = activeCanvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
      }
    }

    if (eraserInitialStrokesRef.current) {
      useCanvasStore.getState().restoreStrokesWithDirty(eraserInitialStrokesRef.current);
      eraserInitialStrokesRef.current = null;
    }
    if (eraserInitialShapesRef.current) {
      useCanvasStore.getState().restoreShapesWithDirty(eraserInitialShapesRef.current);
      eraserInitialShapesRef.current = null;
    }
    if (dragInitialSnapshotRef.current) {
      useCanvasStore.getState().spatialIndex.sync([...dragInitialSnapshotRef.current.strokes, ...dragInitialSnapshotRef.current.shapes]);
      useCanvasStore.setState({
        strokes: dragInitialSnapshotRef.current.strokes,
        shapes: dragInitialSnapshotRef.current.shapes,
        textBlocks: dragInitialSnapshotRef.current.textBlocks,
      });
      dragInitialSnapshotRef.current = null;
    }

    panStartRef.current = null;
    moveDragStartRef.current = null;
    isPointerDownRef.current = false;
    isRightClickEraserRef.current = false;

    useCanvasStore.getState().undo();
    renderSelectionAndCursorLayer();
  }, [renderSelectionAndCursorLayer]);

  const checkAndHandleMouseChord = useCallback(
    (e: React.MouseEvent | MouseEvent | React.PointerEvent): boolean => {
      // События отпускания кнопки никогда не инициируют аккорд
      if (e.type === 'mouseup' || e.type === 'pointerup') {
        if ((e.buttons & 1) === 0 || (e.buttons & 2) === 0) {
          isMouseChordActiveRef.current = false;
        }
        return false;
      }

      // Проверяем одновременное зажатие обеих кнопок (ЛКМ + ПКМ)
      const isBothButtons =
        ((e.buttons & 1) !== 0 && (e.buttons & 2) !== 0) ||
        ((e.type === 'mousedown' || e.type === 'pointerdown') &&
          ((e.button === 0 && (e.buttons & 2) !== 0) || (e.button === 2 && (e.buttons & 1) !== 0)));

      if (!isBothButtons) {
        if ((e.buttons & 1) === 0 || (e.buttons & 2) === 0) {
          isMouseChordActiveRef.current = false;
        }
        return false;
      }

      e.preventDefault();
      e.stopPropagation();

      // Если аккорд для этого зажатия уже сработал — повторно не отменяем
      if (isMouseChordActiveRef.current) {
        return true;
      }

      // Защита от аппаратного дребезга контактов и дублирования событий
      const now = Date.now();
      if (now - lastMouseChordTimeRef.current < 150) {
        return true;
      }

      isMouseChordActiveRef.current = true;
      lastMouseChordTimeRef.current = now;

      const chordType: MouseChordType =
        e.button === 0 && (e.buttons & 2) !== 0 ? 'rmb+lmb' : 'lmb+rmb';
      const configuredAction =
        useShortcutsStore.getState().getActionByMouseChord('rmb+lmb') ||
        useShortcutsStore.getState().getActionByMouseChord(chordType);

      if (configuredAction === 'redo') {
        globalCommandStack.redo();
        renderSelectionAndCursorLayer();
      } else {
        triggerMouseChordUndo(e);
      }
      return true;
    },
    [triggerMouseChordUndo]
  );

  const checkAndHandleMouseChordRef = useRef(checkAndHandleMouseChord);
  checkAndHandleMouseChordRef.current = checkAndHandleMouseChord;

  // Нативный активный перехват колеса мыши: предотвращает зум всей веб-страницы при Ctrl+Scroll
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();

      const rect = container.getBoundingClientRect();
      const screenPoint = {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      };
      cursorScreenPosRef.current = screenPoint;

      if (e.ctrlKey || e.metaKey) {
        // Zoom относительно позиции курсора мыши
        const factor = e.deltaY < 0 ? 1.08 : 0.92;
        let nextCam: Camera;
        useCanvasStore.getState().setCamera((prev) => {
          nextCam = Viewport.zoomAtPoint(prev, screenPoint, factor, { w: rect.width, h: rect.height });
          return nextCam;
        });
        cursorWorldPosRef.current = Viewport.screenToWorld(
          screenPoint,
          useCanvasStore.getState().camera,
          { w: rect.width, h: rect.height }
        );
        renderSelectionAndCursorLayer();
      } else {
        // Pan холста
        const curCam = useCanvasStore.getState().camera;
        if (panStartRef.current) {
          panStartRef.current.camX += e.deltaX / curCam.zoom;
          panStartRef.current.camY += e.deltaY / curCam.zoom;
        }
        const nextCam = {
          ...curCam,
          x: curCam.x + e.deltaX / curCam.zoom,
          y: curCam.y + e.deltaY / curCam.zoom,
        };
        useCanvasStore.getState().setCamera(nextCam);
        cursorWorldPosRef.current = Viewport.screenToWorld(screenPoint, nextCam, { w: rect.width, h: rect.height });
        renderSelectionAndCursorLayer();
      }
    };

    const onMouseDownNative = (e: MouseEvent) => {
      checkAndHandleMouseChordRef.current(e);
    };

    const onWindowPointerUp = (e: PointerEvent | MouseEvent) => {
      if ((e.buttons & 1) === 0 || (e.buttons & 2) === 0) {
        isMouseChordActiveRef.current = false;
      }
      if (e.buttons === 0) {
        if (
          panStartRef.current ||
          moveDragStartRef.current ||
          isPointerDownRef.current ||
          isRightClickEraserRef.current
        ) {
          handleSinglePointerUpRef.current?.(e as unknown as React.PointerEvent);
        }
      }
    };

    const onContextMenuNative = (e: MouseEvent) => {
      // Разрешаем контекстное меню браузера для активного текста (автоисправление, проверка орфографии)
      if ((e.target as HTMLElement)?.closest('.text-block-content, .text-block-container')) {
        return;
      }
      if (isMouseChordActiveRef.current || Date.now() - lastMouseChordTimeRef.current < 400) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onWindowBlur = () => {
      isMouseChordActiveRef.current = false;
      isSpacePressedRef.current = false;
      if (containerRef.current && containerRef.current.style.cursor) {
        containerRef.current.style.cursor = '';
      }
      if (
        panStartRef.current ||
        moveDragStartRef.current ||
        isPointerDownRef.current ||
        isRightClickEraserRef.current
      ) {
        cancelActiveStrokeRef.current?.();
      }
    };

    container.addEventListener('mousedown', onMouseDownNative, { capture: true });
    window.addEventListener('mouseup', onWindowPointerUp, { capture: true });
    window.addEventListener('pointerup', onWindowPointerUp, { capture: true });
    window.addEventListener('blur', onWindowBlur);
    container.addEventListener('contextmenu', onContextMenuNative, { capture: true });
    container.addEventListener('wheel', onWheelNative, { passive: false });

    return () => {
      container.removeEventListener('mousedown', onMouseDownNative, { capture: true });
      window.removeEventListener('mouseup', onWindowPointerUp, { capture: true });
      window.removeEventListener('pointerup', onWindowPointerUp, { capture: true });
      window.removeEventListener('blur', onWindowBlur);
      container.removeEventListener('contextmenu', onContextMenuNative, { capture: true });
      container.removeEventListener('wheel', onWheelNative);
    };
  }, []);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (checkAndHandleMouseChord(e)) {
      return;
    }
  };

  // Одиночный указатель (мышь, стилус или 1 палец в режиме рисования)
  const handleSinglePointerDown = (e: React.PointerEvent) => {
    // Проверка аккорда мыши: ЛКМ + ПКМ (Rocker gesture / Chord click) -> Отмена действия (Ctrl+Z)
    if (checkAndHandleMouseChord(e)) {
      return;
    }

    // Если клик внутри контейнера текста:
    const isInsideText = Boolean((e.target as HTMLElement)?.closest('.text-block-container, .text-block-content'));
    if (isInsideText) {
      // ПКМ по активному тексту — позволяем браузеру открыть контекстное меню для автоисправления
      if (e.button === 2) {
        return;
      }
      // При обычном клике в режиме курсора отдаем управление contentEditable
      if (activeTool === 'cursor') {
        return;
      }
    }

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    useCanvasStore.getState().beginInteraction();
    const screenPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const worldPos = Viewport.screenToWorld(screenPos, camera, viewportSize);

    // 0. Зажатие ПКМ (кнопка 2)
    if (e.button === 2) {
      if (rightClickAction === 'pan') {
        panStartRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          camX: camera.x,
          camY: camera.y,
        };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }
      if (rightClickAction === 'point-eraser' || rightClickAction === 'stroke-eraser') {
        isPointerDownRef.current = true;
        isRightClickEraserRef.current = true;
        eraserInitialStrokesRef.current = [...useCanvasStore.getState().strokes];
        eraserInitialShapesRef.current = [...useCanvasStore.getState().shapes];
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        handleEraserErase(worldPos);
        cursorWorldPosRef.current = worldPos;
        renderSelectionAndCursorLayer();
        return;
      }
      return;
    }

    // 0.1 Дополнительные боковые кнопки мыши (Mouse 4 / Mouse 5)
    if (e.button === 3 || e.button === 4) {
      const mouseTrigger: MouseChordType = e.button === 3 ? 'mouse4' : 'mouse5';
      const sideAction = useShortcutsStore.getState().getActionByMouseChord(mouseTrigger);
      if (sideAction === 'undo') {
        e.preventDefault();
        globalCommandStack.undo();
        renderSelectionAndCursorLayer();
        return;
      }
      if (sideAction === 'redo') {
        e.preventDefault();
        globalCommandStack.redo();
        renderSelectionAndCursorLayer();
        return;
      }
    }

    // 1. Pan режим (Пробел или средняя кнопка мыши / СКМ)
    if (isSpacePressedRef.current || e.button === 1 || activeTool === 'pan') {
      panStartRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        camX: camera.x,
        camY: camera.y,
      };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }

    if (e.button !== 0) return; // Только ЛКМ для остальных инструментов

    // 2. Режим курсора: выбор объектов и перемещение уже выделенных
    if (activeTool === 'cursor') {
      const hit = findItemAtPoint(worldPos);

      // Проверяем, нажат ли уже ранее выделенный объект
      const isHitAlreadySelected = hit && (
        ('points' in hit && selectedStrokeIds.includes(hit.id)) ||
        ('type' in hit && selectedShapeIds.includes(hit.id))
      );

      const bounds = computeSelectionBounds();
      const pad = 10 / camera.zoom;
      const isInsideSelection = bounds &&
        worldPos.x >= bounds.minX - pad &&
        worldPos.x <= bounds.maxX + pad &&
        worldPos.y >= bounds.minY - pad &&
        worldPos.y <= bounds.maxY + pad;

      // Начинаем перетаскивание ТОЛЬКО если объект УЖЕ выделен или кликнули внутри рамки выделения
      if (isHitAlreadySelected || (isInsideSelection && (selectedStrokeIds.length > 0 || selectedShapeIds.length > 0))) {
        moveDragStartRef.current = { clientX: e.clientX, clientY: e.clientY };
        dragInitialSnapshotRef.current = {
          strokes: [...useCanvasStore.getState().strokes],
          shapes: [...useCanvasStore.getState().shapes],
          textBlocks: [...useCanvasStore.getState().textBlocks],
        };
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }

      // Если кликнули на невыделенный объект -> сначала просто ВЫДЕЛЯЕМ его (без случайного сдвига на первом клике!)
      if (hit) {
        if ('points' in hit) {
          setSelection([hit.id], [], []);
        } else if ('type' in hit) {
          setSelection([], [hit.id], []);
        }
        return;
      }

      // Клик в пустое место -> снимаем выделение
      clearSelection();
      return;
    }

    // 3. Рисование пером / маркером (снимаем выделение, если было)
    if (activeTool === 'pen' || activeTool === 'highlighter') {
      if (selectedStrokeIds.length > 0 || selectedShapeIds.length > 0 || selectedTextBlockIds.length > 0) {
        clearSelection();
      }
      isPointerDownRef.current = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

      const activeCanvas = activeCanvasRef.current;
      if (activeCanvas) {
        const ctx = activeCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
          Viewport.applyTransform(ctx, camera, viewportSize, dpr);
        }
      }

      const pt: Point = {
        x: worldPos.x,
        y: worldPos.y,
        pressure: e.pressure > 0 ? e.pressure : 0.5,
        t: Date.now(),
      };
      straight.current = false;
      penPressure.current = activeTool === 'pen' && e.pointerType === 'pen' ? useCanvasStore.getState().pressureStrength : 0;
      strokePointsRef.current = [pt];
      strokeBoundsRef.current = Viewport.computeBounds([pt]);

      if (activeCanvas) {
        const ctx = activeCanvas.getContext('2d');
        if (ctx) {
          drawStrokeToCanvas(ctx, {
            id: 'temp',
            pageId: currentPageId || 'page-default',
            tool: activeTool,
            pathMode: 'polyline',
            pressureStrength: penPressure.current,
            points: [pt],
            color: activeTool === 'pen' ? penColor : highlighterColor,
            baseWidth: activeTool === 'pen' ? penWidth : highlighterWidth,
            opacity: activeTool === 'pen' ? 1.0 : 0.35,
            blendMode: activeTool === 'pen' ? 'source-over' : 'multiply',
            bounds: Viewport.computeBounds([pt]),
            createdAt: Date.now(),
          });
        }
      }
      return;
    }

    // 4. Рисование фигур
    if (activeTool === 'shape') {
      if (selectedStrokeIds.length > 0 || selectedShapeIds.length > 0 || selectedTextBlockIds.length > 0) {
        clearSelection();
      }
      isPointerDownRef.current = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

      const pt: Point = {
        x: worldPos.x,
        y: worldPos.y,
        pressure: 0.5,
        t: Date.now(),
      };
      shapeAnchorRef.current = pt;
      return;
    }

    // 5. Ластик
    if (activeTool === 'stroke-eraser' || activeTool === 'point-eraser') {
      if (selectedStrokeIds.length > 0 || selectedShapeIds.length > 0 || selectedTextBlockIds.length > 0) {
        clearSelection();
      }
      isPointerDownRef.current = true;
      eraserInitialStrokesRef.current = [...useCanvasStore.getState().strokes];
      eraserInitialShapesRef.current = [...useCanvasStore.getState().shapes];
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      handleEraserErase(worldPos);
      return;
    }

    // 6. Лассо: выделение области и перетаскивание уже выделенной группы
    if (activeTool === 'lasso') {
      const bounds = computeSelectionBounds();
      const pad = 12 / camera.zoom;
      const hasAnySelection = selectedStrokeIds.length > 0 || selectedShapeIds.length > 0 || selectedTextBlockIds.length > 0;
      const isInsideSelection = bounds && hasAnySelection &&
        worldPos.x >= bounds.minX - pad &&
        worldPos.x <= bounds.maxX + pad &&
        worldPos.y >= bounds.minY - pad &&
        worldPos.y <= bounds.maxY + pad;

      if (isInsideSelection) {
        // Перетаскиваем уже выделенную группу элементов прямо в режиме лассо
        moveDragStartRef.current = { clientX: e.clientX, clientY: e.clientY };
        dragInitialSnapshotRef.current = {
          strokes: [...useCanvasStore.getState().strokes],
          shapes: [...useCanvasStore.getState().shapes],
          textBlocks: [...useCanvasStore.getState().textBlocks],
        };
        if (containerRef.current) {
          containerRef.current.style.cursor = 'grabbing';
        }
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        return;
      }

      // Клик вне рамки выделения — сбрасываем старое выделение и начинаем чистое выделение области
      clearSelection();
      isPointerDownRef.current = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      lassoPointsRef.current = [{ ...worldPos, pressure: 0.5, t: Date.now() }];
      return;
    }
  };

  const handleEraserErase = (worldPos: { x: number; y: number }) => {
    const eraserRadius = (eraserSize || 16) / camera.zoom;
    const searchRange = {
      minX: worldPos.x - eraserRadius - 10,
      minY: worldPos.y - eraserRadius - 10,
      maxX: worldPos.x + eraserRadius + 10,
      maxY: worldPos.y + eraserRadius + 10,
    };

    const candidates = spatialIndex.query(searchRange);

    // Стирание фигур (удаляются целиком при касании ластиком как в OneNote)
    const shapesToDelete: string[] = [];
    for (const item of candidates) {
      if ('type' in item) {
        if (isShapeHitByEraser(item as ShapeObject, worldPos, eraserRadius)) {
          shapesToDelete.push(item.id);
        }
      }
    }
    if (shapesToDelete.length > 0) {
      deleteShapesSilent(shapesToDelete);
    }

    const isPointMode = isRightClickEraserRef.current
      ? (rightClickAction === 'point-eraser')
      : (activeTool === 'point-eraser');

    if (isPointMode) {
      const strokesToReplace = new Map<string, Stroke[]>();
      let modified = false;

      for (const item of candidates) {
        if ('points' in item) {
          const splitStrokes = erasePointsFromStroke(item, worldPos, eraserRadius);
          if (splitStrokes.length !== 1 || splitStrokes[0].points.length !== item.points.length) {
            strokesToReplace.set(item.id, splitStrokes);
            modified = true;
          }
        }
      }

      if (modified) {
        replaceStrokesSilent(strokesToReplace);
      }
    } else {
      // Поштриховой ластик
      const toDelete: string[] = [];
      for (const item of candidates) {
        if ('points' in item) {
          for (const p of item.points) {
            const dist = Math.hypot(p.x - worldPos.x, p.y - worldPos.y);
            if (dist < eraserRadius + item.baseWidth / 2) {
              toDelete.push(item.id);
              break;
            }
          }
        }
      }

      if (toDelete.length > 0) {
        deleteStrokesSilent(toDelete);
      }
    }
  };

  const inkPath = (raw: Point[]): Pick<Stroke, 'points' | 'pathMode' | 'pressureStrength'> => {
    if (activeTool !== 'pen') return { points: raw };
    const points = straight.current ? [raw[0], raw[raw.length - 1]] :
      smoothPen(raw, useCanvasStore.getState().smoothing, camera.zoom);
    return { points, pathMode: 'polyline', pressureStrength: penPressure.current };
  };

  const handleSinglePointerMove = (e: React.PointerEvent) => {
    // Проверка аккорда мыши (ЛКМ + ПКМ) во время движения
    if (checkAndHandleMouseChord(e)) {
      return;
    }

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    // Защита от залипания: если указатель — мышь и ни одна кнопка не зажата (buttons === 0),
    // немедленно завершаем любые активные действия (панорамирование, перемещение, рисование, ластик)
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      if (panStartRef.current || moveDragStartRef.current || isPointerDownRef.current || isRightClickEraserRef.current) {
        handleSinglePointerUp(e);
        return;
      }
    }

    // Панорамирование
    if (panStartRef.current) {
      const dx = (e.clientX - panStartRef.current.clientX) / camera.zoom;
      const dy = (e.clientY - panStartRef.current.clientY) / camera.zoom;
      setCamera({
        ...camera,
        x: panStartRef.current.camX - dx,
        y: panStartRef.current.camY - dy,
      });
      return;
    }

    // Перемещение выделенных элементов
    if (moveDragStartRef.current) {
      const dx = (e.clientX - moveDragStartRef.current.clientX) / camera.zoom;
      const dy = (e.clientY - moveDragStartRef.current.clientY) / camera.zoom;
      moveSelectedItems(dx, dy);
      moveDragStartRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (containerRef.current) {
        containerRef.current.style.cursor = 'grabbing';
      }
      return;
    }

    const screenPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    cursorScreenPosRef.current = screenPos;
    const worldPos = Viewport.screenToWorld(screenPos, camera, viewportSize);

    // Динамический курсор 'move' при наведении на выделенные элементы (в режиме лассо или курсора)
    if (activeTool === 'lasso' || activeTool === 'cursor') {
      const hasSelection =
        selectedStrokeIds.length > 0 ||
        selectedShapeIds.length > 0 ||
        selectedTextBlockIds.length > 0;
      if (hasSelection && containerRef.current) {
        const bounds = computeSelectionBounds();
        const pad = 12 / camera.zoom;
        const isInsideSelection = bounds &&
          worldPos.x >= bounds.minX - pad &&
          worldPos.x <= bounds.maxX + pad &&
          worldPos.y >= bounds.minY - pad &&
          worldPos.y <= bounds.maxY + pad;
        if (isInsideSelection) {
          containerRef.current.style.cursor = 'move';
        } else if (containerRef.current.style.cursor === 'move') {
          containerRef.current.style.cursor = '';
        }
      } else if (containerRef.current && containerRef.current.style.cursor === 'move') {
        containerRef.current.style.cursor = '';
      }
    } else if (containerRef.current && containerRef.current.style.cursor === 'move') {
      containerRef.current.style.cursor = '';
    }

    // ПКМ точечный ластик при зажатой правой кнопке мыши
    if (isRightClickEraserRef.current && isPointerDownRef.current) {
      handleEraserErase(worldPos);
      cursorWorldPosRef.current = worldPos;
      renderSelectionAndCursorLayer();
      return;
    }

    // Всегда обновляем позицию курсора для индикаторов (ластик, кружок пера)
    cursorWorldPosRef.current = worldPos;
    if (
      activeTool === 'point-eraser' ||
      activeTool === 'stroke-eraser' ||
      ((activeTool === 'pen' || activeTool === 'highlighter') && penCursorStyle === 'circle')
    ) {
      renderSelectionAndCursorLayer();
    }

    if (!isPointerDownRef.current) return;

    // Ластик при зажатом ЛКМ
    if (activeTool === 'stroke-eraser' || activeTool === 'point-eraser') {
      handleEraserErase(worldPos);
      return;
    }

    // Перо / Маркер
    if (activeTool === 'pen' || activeTool === 'highlighter') {
      const pt: Point = {
        x: worldPos.x,
        y: worldPos.y,
        pressure: e.pressure > 0 ? e.pressure : 0.5,
        t: Date.now(),
      };
      const nativeEvent = 'nativeEvent' in e ? e.nativeEvent : e;
      const samples = nativeEvent.getCoalescedEvents?.() || [];
      const events = samples.length ? samples : [e];
      for (const sample of events) {
        const position = Viewport.screenToWorld({ x: sample.clientX - rect.left, y: sample.clientY - rect.top }, camera, viewportSize);
        const point = { ...pt, ...position, pressure: sample.pressure > 0 ? sample.pressure : 0.5 };
        strokePointsRef.current.push(point);
        const bounds = strokeBoundsRef.current;
        bounds.minX = Math.min(bounds.minX, point.x - 4);
        bounds.minY = Math.min(bounds.minY, point.y - 4);
        bounds.maxX = Math.max(bounds.maxX, point.x + 4);
        bounds.maxY = Math.max(bounds.maxY, point.y + 4);
      }

      const preview = () => previewFrame.request(() => {
        // Отрисовываем текущий штрих на activeCanvas
        const activeCanvas = activeCanvasRef.current;
        if (activeCanvas) {
          const ctx = activeCanvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
            Viewport.applyTransform(ctx, camera, viewportSize, dpr);

            const tempStroke: Stroke = {
              id: 'temp',
              pageId: currentPageId || 'page-default',
              tool: activeTool,
              ...inkPath(strokePointsRef.current),
              color: activeTool === 'pen' ? penColor : highlighterColor,
              baseWidth: activeTool === 'pen' ? penWidth : highlighterWidth,
              opacity: activeTool === 'pen' ? 1.0 : 0.35,
              blendMode: activeTool === 'pen' ? 'source-over' : 'multiply',
              bounds: strokeBoundsRef.current,
              createdAt: Date.now(),
            };

            drawStrokeToCanvas(ctx, tempStroke);
          }
        }
      });
      preview();
      clearTimeout(straightTimer.current);
      if (activeTool === 'pen' && !straight.current && useCanvasStore.getState().straighten) {
        straightTimer.current = setTimeout(() => {
          if (isPointerDownRef.current && canStraighten(strokePointsRef.current, camera.zoom)) {
            straight.current = true;
            preview();
          }
        }, 500);
      }
      return;
    }

    // Фигуры
    if (activeTool === 'shape' && shapeAnchorRef.current) {
      previewFrame.request(() => {
        if (!shapeAnchorRef.current) return;
        const activeCanvas = activeCanvasRef.current;
        if (activeCanvas) {
          const ctx = activeCanvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
            Viewport.applyTransform(ctx, camera, viewportSize, dpr);

            const endPt = e.shiftKey
              ? snapShapeEndPoint(shapeAnchorRef.current, { ...worldPos, pressure: 0.5, t: 0 }, shapeType)
              : { ...worldPos, pressure: 0.5, t: 0 };

            const tempShape: ShapeObject = {
              id: 'temp-shape',
              pageId: currentPageId || '',
              type: shapeType,
              ...(shapeType === 'axis' ? { axisMode: 'four-quadrant' as const } : {}),
              anchor: shapeAnchorRef.current,
              end: endPt,
              style: { color: shapeColor, width: shapeWidth },
              bounds: computeShapeBounds(shapeAnchorRef.current, endPt, shapeWidth),
            };

            drawShapeToCanvas(ctx, tempShape);
          }
        }
      });
      return;
    }

    // Лассо
    if (activeTool === 'lasso') {
      lassoPointsRef.current.push({ ...worldPos, pressure: 0.5, t: Date.now() });

      previewFrame.request(() => {
        const selCanvas = selectionCanvasRef.current;
        if (selCanvas) {
          const ctx = selCanvas.getContext('2d');
          if (ctx) {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, selCanvas.width, selCanvas.height);
            Viewport.applyTransform(ctx, camera, viewportSize, dpr);

            ctx.save();
            ctx.strokeStyle = '#7719aa';
            ctx.lineWidth = 1.5 / camera.zoom;
            ctx.setLineDash([4 / camera.zoom, 4 / camera.zoom]);
            ctx.beginPath();
            for (let i = 0; i < lassoPointsRef.current.length; i++) {
              const p = lassoPointsRef.current[i];
              if (i === 0) ctx.moveTo(p.x, p.y);
              else ctx.lineTo(p.x, p.y);
            }
            ctx.stroke();
            ctx.restore();
          }
        }
      });
      return;
    }
  };

  const finalizeEraserGesture = useCallback((isRmb: boolean) => {
    const prevStrokes = eraserInitialStrokesRef.current;
    const prevShapes = eraserInitialShapesRef.current;
    const currStrokes = useCanvasStore.getState().strokes;
    const currShapes = useCanvasStore.getState().shapes;

    eraserInitialStrokesRef.current = null;
    eraserInitialShapesRef.current = null;

    const isStrokesDiff =
      !!prevStrokes &&
      (prevStrokes.length !== currStrokes.length ||
        prevStrokes.some((s, idx) => s.id !== currStrokes[idx]?.id || s.points.length !== currStrokes[idx]?.points.length));

    const isShapesDiff =
      !!prevShapes &&
      (prevShapes.length !== currShapes.length ||
        prevShapes.some((sh, idx) => sh.id !== currShapes[idx]?.id));

    if (isStrokesDiff || isShapesDiff) {
      globalCommandStack.execute({
        execute: () => {
          if (isStrokesDiff) useCanvasStore.getState().restoreStrokesWithDirty(currStrokes);
          if (isShapesDiff) useCanvasStore.getState().restoreShapesWithDirty(currShapes);
        },
        undo: () => {
          if (prevStrokes && isStrokesDiff) useCanvasStore.getState().restoreStrokesWithDirty(prevStrokes);
          if (prevShapes && isShapesDiff) useCanvasStore.getState().restoreShapesWithDirty(prevShapes);
        },
        description: isRmb ? 'Стирание ПКМ-ластиком' : 'Стирание ластиком',
      });
    }
  }, []);

  const releasePointerCaptureSafely = (e: React.PointerEvent | PointerEvent) => {
    try {
      if (containerRef.current?.hasPointerCapture?.(e.pointerId)) {
        containerRef.current.releasePointerCapture(e.pointerId);
      } else if ('currentTarget' in e && (e.currentTarget as HTMLElement)?.hasPointerCapture?.(e.pointerId)) {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  const handleSinglePointerUp = (e: React.PointerEvent | PointerEvent) => {
    clearTimeout(straightTimer.current);
    previewFrame.cancel();
    useCanvasStore.getState().endInteraction();
    if ((e.buttons & 1) === 0 || (e.buttons & 2) === 0) {
      isMouseChordActiveRef.current = false;
    }

    if (panStartRef.current) {
      panStartRef.current = null;
      releasePointerCaptureSafely(e);
      return;
    }

    if (moveDragStartRef.current) {
      moveDragStartRef.current = null;
      if (dragInitialSnapshotRef.current) {
        commitMoveItems(
          dragInitialSnapshotRef.current.strokes,
          dragInitialSnapshotRef.current.shapes,
          dragInitialSnapshotRef.current.textBlocks
        );
        dragInitialSnapshotRef.current = null;
      }
      if (containerRef.current) {
        containerRef.current.style.cursor = '';
      }
      releasePointerCaptureSafely(e);
      return;
    }

    // Завершение ПКМ ластика
    if (isRightClickEraserRef.current) {
      finalizeEraserGesture(true);
      isRightClickEraserRef.current = false;
      isPointerDownRef.current = false;
      renderSelectionAndCursorLayer();
      releasePointerCaptureSafely(e);
      return;
    }

    if (!isPointerDownRef.current) return;
    isPointerDownRef.current = false;

    releasePointerCaptureSafely(e);

    // Завершение штриха пера / маркера
    if (activeTool === 'pen' || activeTool === 'highlighter') {
      const rawPoints = strokePointsRef.current;
      if (rawPoints.length > 0) {
        const pageId = currentPageId || useCanvasStore.getState().currentPageId || 'page-default';
        const ink = inkPath(rawPoints);
        const width = activeTool === 'pen' ? penWidth : highlighterWidth;
        if (ink.points.length > 300 && !ink.pressureStrength) {
          ink.points = simplifyDouglasPeucker(ink.points, activeTool === 'pen' ? .12 / camera.zoom : .5);
        }

        const newStroke: Stroke = {
          id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          pageId,
          tool: activeTool,
          ...ink,
          color: activeTool === 'pen' ? penColor : highlighterColor,
          baseWidth: activeTool === 'pen' ? penWidth : highlighterWidth,
          opacity: activeTool === 'pen' ? 1.0 : 0.35,
          blendMode: activeTool === 'pen' ? 'source-over' : 'multiply',
          bounds: Viewport.computeBounds(ink.points, Math.max(4, width)),
          createdAt: Date.now(),
        };

        addStroke(newStroke);
      }

      strokePointsRef.current = [];
      const activeCanvas = activeCanvasRef.current;
      if (activeCanvas) {
        const ctx = activeCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
        }
      }
      return;
    }

    // Завершение фигуры
    if (activeTool === 'shape' && shapeAnchorRef.current) {
      const pageId = currentPageId || useCanvasStore.getState().currentPageId || 'page-default';
      const rect = containerRef.current?.getBoundingClientRect();
      const screenPos = { x: e.clientX - (rect?.left || 0), y: e.clientY - (rect?.top || 0) };
      const worldPos = Viewport.screenToWorld(screenPos, camera, viewportSize);

      const endPt = e.shiftKey
        ? snapShapeEndPoint(shapeAnchorRef.current, { ...worldPos, pressure: 0.5, t: 0 }, shapeType)
        : { ...worldPos, pressure: 0.5, t: 0 };

      const now = Date.now();
      const newShape: ShapeObject = {
        id: `shape-${now}-${Math.random().toString(36).slice(2, 6)}`,
        pageId,
        type: shapeType,
        ...(shapeType === 'axis' ? { axisMode: 'four-quadrant' as const } : {}),
        anchor: shapeAnchorRef.current,
        end: endPt,
        style: { color: shapeColor, width: shapeWidth },
        bounds: computeShapeBounds(shapeAnchorRef.current, endPt, shapeWidth),
        createdAt: now,
      };

      addShape(newShape);
      shapeAnchorRef.current = null;

      const activeCanvas = activeCanvasRef.current;
      if (activeCanvas) {
        const ctx = activeCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
        }
      }
      return;
    }

    // Завершение ластика: фиксируем действие в стеке отмены (Ctrl+Z)
    if (activeTool === 'stroke-eraser' || activeTool === 'point-eraser') {
      finalizeEraserGesture(false);
      renderSelectionAndCursorLayer();
      return;
    }

    // Завершение лассо: вычисляем выделенные элементы
    if (activeTool === 'lasso') {
      const lassoPts = lassoPointsRef.current;
      let pathLength = 0;
      for (let i = 1; i < lassoPts.length; i++) {
        pathLength += Math.hypot(lassoPts[i].x - lassoPts[i - 1].x, lassoPts[i].y - lassoPts[i - 1].y);
      }

      // Если лассо слишком короткое (< 30px) или меньше 4 точек (обычный клик или дрожание мыши),
      // не захватываем ничего! Это был просто клик на холсте для сброса выделения.
      if (lassoPts.length >= 4 && pathLength >= 30) {
        const lassoBounds = Viewport.computeBounds(lassoPts);
        const candidates = spatialIndex.query(lassoBounds);
        const selectedStrokes: string[] = [];
        const selectedShapes: string[] = [];
        const selectedTextBlocks: string[] = [];

        for (const item of candidates) {
          if ('points' in item) {
            const pts = item.points;
            if (pts.length > 0) {
              let insideCount = 0;
              for (const p of pts) {
                if (isPointInPolygon(p, lassoPts)) insideCount++;
              }
              if (insideCount / pts.length >= 0.4) {
                selectedStrokes.push(item.id);
              }
            }
          } else if ('type' in item) {
            const mid = { x: (item.anchor.x + item.end.x) / 2, y: (item.anchor.y + item.end.y) / 2 };
            const anchorIn = isPointInPolygon(item.anchor, lassoPts);
            const endIn = isPointInPolygon(item.end, lassoPts);
            const midIn = isPointInPolygon(mid, lassoPts);
            if ((anchorIn ? 1 : 0) + (endIn ? 1 : 0) + (midIn ? 1 : 0) >= 2) {
              selectedShapes.push(item.id);
            }
          }
        }

        // Захватываем текстовые блоки внутри контура лассо
        for (const tb of textBlocks) {
          const h = textBlockHeights[tb.id] || tb.height || 60;
          const center = { x: tb.x + tb.width / 2, y: tb.y + h / 2 };
          if (isPointInPolygon(center, lassoPts)) {
            selectedTextBlocks.push(tb.id);
          }
        }

        if (selectedStrokes.length > 0 || selectedShapes.length > 0 || selectedTextBlocks.length > 0) {
          setSelection(selectedStrokes, selectedShapes, selectedTextBlocks);
        } else {
          clearSelection();
        }
      } else {
        clearSelection();
      }

      lassoPointsRef.current = [];
      const selCanvas = selectionCanvasRef.current;
      if (selCanvas) {
        const ctx = selCanvas.getContext('2d');
        ctx?.clearRect(0, 0, selCanvas.width, selCanvas.height);
      }
      renderSelectionAndCursorLayer();
      return;
    }
  };

  // Отмена незавершённого одиночного штриха (буферизация при двухпальцевом жесте или palm rejection)
  const cancelActiveStroke = useCallback(() => {
    clearTimeout(straightTimer.current);
    previewFrame.cancel();
    useCanvasStore.getState().endInteraction();
    strokePointsRef.current = [];
    shapeAnchorRef.current = null;
    lassoPointsRef.current = [];
    isPointerDownRef.current = false;
    isRightClickEraserRef.current = false;
    panStartRef.current = null;
    moveDragStartRef.current = null;

    const activeCanvas = activeCanvasRef.current;
    if (activeCanvas) {
      const ctx = activeCanvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, activeCanvas.width, activeCanvas.height);
      }
    }
    renderSelectionAndCursorLayer();
  }, [renderSelectionAndCursorLayer]);

  const gestureManagerRef = useRef<GestureManager | null>(null);
  useEffect(() => {
    const unregister = registerCanvasPageLeave(() => {
      const event = lastPointerEventRef.current;
      if (event) handleSinglePointerUpRef.current?.(event);
      gestureManagerRef.current?.reset();
      cancelActiveStrokeRef.current?.();
      dragInitialSnapshotRef.current = null;
      eraserInitialStrokesRef.current = null;
      eraserInitialShapesRef.current = null;
      lastPointerEventRef.current = null;
    });
    return () => { unregister(); gestureManagerRef.current?.reset(); };
  }, []);

  const gestureCallbacksRef = useRef({
    onPanZoom: ({ dx, dy, scale, screenCenter }: { dx: number; dy: number; scale: number; screenCenter: { x: number; y: number } }) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const vp = {
        w: rect?.width || viewportSize.w,
        h: rect?.height || viewportSize.h,
      };
      useCanvasStore.getState().setCamera((prev) => {
        let nextCam = prev;
        if (Math.abs(scale - 1) > 0.001) {
          nextCam = Viewport.zoomAtPoint(prev, screenCenter, scale, vp);
        }
        return {
          ...nextCam,
          x: nextCam.x - dx / nextCam.zoom,
          y: nextCam.y - dy / nextCam.zoom,
        };
      });
    },
    onUndo: () => {
      globalCommandStack.undo();
    },
    onRedo: () => {
      globalCommandStack.redo();
    },
    onDoubleTap: (screenPos: { x: number; y: number }) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const vp = {
        w: rect?.width || viewportSize.w,
        h: rect?.height || viewportSize.h,
      };
      useCanvasStore.getState().setCamera((prev) => {
        const targetZoom = Math.abs(prev.zoom - 1.0) < 0.08 ? 1.5 : 1.0;
        return Viewport.zoomAtPoint(prev, screenPos, targetZoom / prev.zoom, vp);
      });
    },
    onLongPress: (_screenPos: { x: number; y: number }) => {
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try {
          navigator.vibrate(40);
        } catch {}
      }
    },
    onSinglePointerDown: (e: PointerEvent | React.PointerEvent) => {
      handleSinglePointerDown(e as React.PointerEvent);
    },
    onSinglePointerMove: (e: PointerEvent | React.PointerEvent) => {
      handleSinglePointerMove(e as React.PointerEvent);
    },
    onSinglePointerUp: (e: PointerEvent | React.PointerEvent) => {
      handleSinglePointerUp(e as React.PointerEvent);
    },
    onCancelActiveStroke: () => {
      cancelActiveStroke();
    },
  });

  gestureCallbacksRef.current.onSinglePointerDown = (e) => handleSinglePointerDown(e as React.PointerEvent);
  gestureCallbacksRef.current.onSinglePointerMove = (e) => handleSinglePointerMove(e as React.PointerEvent);
  gestureCallbacksRef.current.onSinglePointerUp = (e) => handleSinglePointerUp(e as React.PointerEvent);
  gestureCallbacksRef.current.onCancelActiveStroke = cancelActiveStroke;
  handleSinglePointerUpRef.current = handleSinglePointerUp;
  cancelActiveStrokeRef.current = cancelActiveStroke;

  if (!gestureManagerRef.current) {
    gestureManagerRef.current = new GestureManager(
      {
        onPanZoom: (params) => gestureCallbacksRef.current.onPanZoom(params),
        onUndo: () => gestureCallbacksRef.current.onUndo(),
        onRedo: () => gestureCallbacksRef.current.onRedo(),
        onDoubleTap: (pos) => gestureCallbacksRef.current.onDoubleTap(pos),
        onLongPress: (pos) => gestureCallbacksRef.current.onLongPress(pos),
        onSinglePointerDown: (e) => gestureCallbacksRef.current.onSinglePointerDown(e),
        onSinglePointerMove: (e) => gestureCallbacksRef.current.onSinglePointerMove(e),
        onSinglePointerUp: (e) => gestureCallbacksRef.current.onSinglePointerUp(e),
        onCancelActiveStroke: () => gestureCallbacksRef.current.onCancelActiveStroke(),
      },
      { drawWithTouch }
    );
  }

  useEffect(() => {
    gestureManagerRef.current?.updateOptions({ drawWithTouch });
  }, [drawWithTouch]);

  const handlePointerDown = (e: React.PointerEvent) => {
    lastPointerEventRef.current = e;
    gestureManagerRef.current?.handlePointerDown(e);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    lastPointerEventRef.current = e;
    gestureManagerRef.current?.handlePointerMove(e);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if ((e.buttons & 1) === 0 || (e.buttons & 2) === 0) {
      isMouseChordActiveRef.current = false;
    }
    gestureManagerRef.current?.handlePointerUp(e);
  };

  const handlePointerLeave = () => {
    isMouseChordActiveRef.current = false;
    cursorScreenPosRef.current = null;
    if (cursorWorldPosRef.current) {
      cursorWorldPosRef.current = null;
      renderSelectionAndCursorLayer();
    }
    if (!moveDragStartRef.current && !panStartRef.current && !isPointerDownRef.current) {
      if (containerRef.current && containerRef.current.style.cursor) {
        containerRef.current.style.cursor = '';
      }
    }
  };

  // Двойной клик на холсте для создания заметки в точке курсора
  const handleDoubleClick = (e: React.MouseEvent) => {
    if (activeTool !== 'cursor' && !isSpacePressedRef.current) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || !currentPageId) return;

    const screenPos = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    const worldPos = Viewport.screenToWorld(screenPos, camera, viewportSize);

    const newId = `tb-${Date.now()}`;
    addTextBlock({
      id: newId,
      pageId: currentPageId || 'page-default',
      x: Math.round(worldPos.x),
      y: Math.round(worldPos.y),
      width: 400,
      contentHTML: '',
      zIndex: 10 + textBlocks.length,
    });
    setSelection([], [], [newId]);
  };

  return (
    <div
      ref={containerRef}
      className={`infinite-canvas-viewport tool-${activeTool} cursor-style-${penCursorStyle}`}
      onContextMenu={(e) => {
        // Разрешаем стандартное контекстное меню браузера для активного текста (автоисправление)
        if ((e.target as HTMLElement)?.closest('.text-block-content, .text-block-container')) {
          return;
        }
        e.preventDefault();
      }}
      onMouseDown={handleMouseDown}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }
      }}
      onDrop={async (e) => {
        const files = Array.from(e.dataTransfer.files).filter((f) =>
          f.type.startsWith('image/')
        );
        if (files.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const rect = containerRef.current?.getBoundingClientRect();
          if (!rect) return;
          for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const screenPoint = {
              x: e.clientX - rect.left + i * 20,
              y: e.clientY - rect.top + i * 20,
            };
            await handleInsertImageAtPositionRef.current?.(file, screenPoint);
          }
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={handlePointerUp}
      onDoubleClick={handleDoubleClick}
      style={{
        position: 'relative',
        flex: 1,
        height: '100%',
        overflow: 'hidden',
        touchAction: 'none',
        overscrollBehavior: 'none',
      }}
    >
      {/* Слой 1: Фон (клетка, линейка или чистый) */}
      <BackgroundLayer
        camera={camera}
        background={background}
        viewportSize={viewportSize}
        dpr={dpr}
      />

      {/* Слой 2: Основной контент (закоммиченные штрихи и фигуры) */}
      <canvas
        ref={contentCanvasRef}
        className="canvas-layer canvas-content"
        width={viewportSize.w * dpr}
        height={viewportSize.h * dpr}
        style={{ width: viewportSize.w, height: viewportSize.h }}
      />

      {/* Слой 3: Временный штрих в процессе рисования */}
      <canvas
        ref={activeCanvasRef}
        className="canvas-layer canvas-active"
        width={viewportSize.w * dpr}
        height={viewportSize.h * dpr}
        style={{ width: viewportSize.w, height: viewportSize.h }}
      />

      {/* Слой 4: Выделение, лассо и рамка */}
      <canvas
        ref={selectionCanvasRef}
        className="canvas-layer canvas-selection"
        width={viewportSize.w * dpr}
        height={viewportSize.h * dpr}
        style={{ width: viewportSize.w, height: viewportSize.h }}
      />

      {/* Слой 5: DOM-оверлей для текстовых контейнеров с KaTeX */}
      <TextOverlay camera={camera} viewportSize={viewportSize} />
    </div>
  );
};

/**
 * Алгоритм Ray-casting для проверки принадлежности точки полигону лассо
 */
function isPointInPolygon(point: { x: number; y: number }, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect = yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
