import type { Guide } from '../canvas/stroke/guides';
import { initialDrawing, type DrawingOptions } from '../canvas/stroke/construction';
import { transformInk, type InkEdit } from '../canvas/stroke/transform';
import { create } from 'zustand';
import {
  ToolType,
  ShapeType,
  Camera,
  CanvasBackground,
  Stroke,
  ShapeObject,
  PenCursorStyle,
  RightClickAction,
} from '../types/canvas';
import { TextBlock } from '../types/textblock';
import {
  savePageDiff,
  savePageFull,
  loadPageData,
  PageDiff,
} from '../db/storage';
import type { Cut } from '../canvas/stroke/eraser';
import { type SpatialItem, SpatialIndex } from '../canvas/engine/SpatialIndex';
import { globalCommandStack } from '../canvas/history/CommandStack';
import { recordAssetHistory, resetAssetHistory } from '../db/assetHistory';

export interface PenOptions {
  penWidth: number;
  penColor: string;
  smoothing: number;
  pressureStrength: number;
  straighten: boolean;
}

export function readPen(key: string): PenOptions | null {
  try {
    const pen = JSON.parse(localStorage.getItem(key) || 'null');
    if (pen && Number.isFinite(pen.penWidth) && pen.penWidth >= .5 && pen.penWidth <= 50 &&
        Number.isFinite(pen.smoothing) && pen.smoothing >= 0 && pen.smoothing <= 100 &&
        Number.isFinite(pen.pressureStrength) && pen.pressureStrength >= 0 && pen.pressureStrength <= 1 &&
        typeof pen.straighten === 'boolean' && /^#[0-9a-f]{6}$/i.test(pen.penColor)) {
      const { penWidth, penColor, smoothing, pressureStrength, straighten } = pen;
      return { penWidth, penColor, smoothing, pressureStrength, straighten };
    }
  } catch { /* Settings are optional in restricted storage. */ }
  return null;
}

interface PageDirtyTracker {
  strokesPut: Map<string, Stroke>;
  strokesDelete: Set<string>;
  shapesPut: Map<string, ShapeObject>;
  shapesDelete: Set<string>;
  textBlocksPut: Map<string, TextBlock>;
  textBlocksDelete: Set<string>;
  metadata: Partial<{ camera: Camera; background: CanvasBackground }> | null;
  fullSync?: boolean;
}

const pageDirtyMap = new Map<string, PageDirtyTracker>();
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const maxSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingSaves = new Map<string, Promise<void>>();
const pageLeaveListeners = new Set<() => void>();
export function registerCanvasPageLeave(listener: () => void): () => void {
  pageLeaveListeners.add(listener);
  return () => { pageLeaveListeners.delete(listener); };
}

export function finishPageInteraction() {
  for (const listener of pageLeaveListeners) listener();
}

function restoreDirty(pageId: string, failed: PageDirtyTracker) {
  const newer = getOrCreateDirty(pageId);
  for (const [oldPut, oldDelete, newPut, newDelete] of [
    [failed.strokesPut, failed.strokesDelete, newer.strokesPut, newer.strokesDelete],
    [failed.shapesPut, failed.shapesDelete, newer.shapesPut, newer.shapesDelete],
    [failed.textBlocksPut, failed.textBlocksDelete, newer.textBlocksPut, newer.textBlocksDelete],
  ] as [Map<string, Stroke | ShapeObject | TextBlock>, Set<string>, Map<string, Stroke | ShapeObject | TextBlock>, Set<string>][]) {
    for (const [id, value] of oldPut) if (!newPut.has(id) && !newDelete.has(id)) newPut.set(id, value);
    for (const id of oldDelete) if (!newPut.has(id) && !newDelete.has(id)) newDelete.add(id);
  }
  newer.metadata = failed.metadata || newer.metadata ? { ...failed.metadata, ...newer.metadata } : null;
  newer.fullSync = failed.fullSync || newer.fullSync;
}

function getOrCreateDirty(pageId: string): PageDirtyTracker {
  let d = pageDirtyMap.get(pageId);
  if (!d) {
    d = {
      strokesPut: new Map(),
      strokesDelete: new Set(),
      shapesPut: new Map(),
      shapesDelete: new Set(),
      textBlocksPut: new Map(),
      textBlocksDelete: new Set(),
      metadata: null,
    };
    pageDirtyMap.set(pageId, d);
  }
  return d;
}

interface CanvasState {
  // История
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;

  // Инструменты
  activeTool: ToolType;
  penColor: string;
  penWidth: number;
  smoothing: number;
  pressureStrength: number;
  straighten: boolean;
  setPenOptions: (options: Partial<PenOptions>) => void;
  highlighterColor: string;
  highlighterWidth: number;
  markerStraight: boolean;
  markerTip: 'round' | 'flat';
  markerOpacity: number;
  recognizeShapes: boolean;
  guide: Guide | null;
  drawing: DrawingOptions;
  shapeType: ShapeType;
  shapeColor: string;
  shapeWidth: number;

  // Камера и фон текущей страницы
  camera: Camera;
  background: CanvasBackground;

  // Контент страницы
  currentPageId: string | null;
  strokes: Stroke[];
  shapes: ShapeObject[];
  textBlocks: TextBlock[];

  // Выделение (Lasso / Cursor)
  selectedStrokeIds: string[];
  selectedShapeIds: string[];
  selectedTextBlockIds: string[];

  // Пространственный индекс
  spatialIndex: SpatialIndex;

  // Статус сохранения
  saveStatus: 'saved' | 'unsaved' | 'saving' | 'error';
  saveError: string | null;

  // Действия
  setActiveTool: (tool: ToolType) => void;
  setPenColor: (color: string) => void;
  setPenWidth: (width: number) => void;
  setHighlighterColor: (color: string) => void;
  setHighlighterWidth: (width: number) => void;
  setShapeType: (type: ShapeType) => void;
  setShapeColor: (color: string) => void;
  setShapeWidth: (width: number) => void;

  setCamera: (camera: Camera | ((prev: Camera) => Camera)) => void;
  setBackground: (bg: CanvasBackground) => void;

  loadPage: (pageId: string | null, initialCamera?: Camera, initialBg?: CanvasBackground) => Promise<void>;

  replaceInk: (remove: SpatialItem[], add: SpatialItem[]) => void;
  commitErase: (strokes: Stroke[], shapes: ShapeObject[]) => void;
  markerOnly: boolean;
  addStroke: (stroke: Stroke) => void;
  removeStroke: (strokeId: string) => void;
  deleteStrokes: (strokeIds: string[]) => void;
  deleteStrokesSilent: (strokeIds: string[]) => void;
  replaceStrokes: (replacements: Map<string, Stroke[]>) => void;
  replaceStrokesSilent: (replacements: Map<string, Stroke[]>) => void;

  addShape: (shape: ShapeObject) => void;
  removeShape: (shapeId: string) => void;
  deleteShapesSilent: (shapeIds: string[]) => void;
  restoreShapesWithDirty: (shapes: ShapeObject[]) => void;
  updateSelectedShapesColor: (color: string) => void;

  addTextBlock: (block: TextBlock) => void;
  editText: (id: string, html: string | null, finish?: boolean) => void;
  updateTextBlock: (id: string, updates: Partial<TextBlock>) => void;
  updateTextBlockWithHistory: (id: string, updates: Partial<TextBlock>, description?: string) => void;
  removeTextBlock: (id: string) => void;
  restoreStrokesWithDirty: (strokes: Stroke[]) => void;

  // Настройки пера и палитры
  drawWithTouch: boolean;
  setDrawWithTouch: (enabled: boolean) => void;
  toggleDrawWithTouch: () => void;
  penCursorStyle: PenCursorStyle;
  setPenCursorStyle: (style: PenCursorStyle) => void;
  rightClickAction: RightClickAction;
  setRightClickAction: (action: RightClickAction) => void;
  eraserSize: number;
  setEraserSize: (size: number) => void;
  quickColors: string[];
  setQuickColors: (colors: string[]) => void;
  updateQuickColor: (index: number, color: string) => void;

  // Измеренная высота текстовых блоков для хитбокса
  textBlockHeights: Record<string, number>;
  setTextBlockHeight: (id: string, height: number) => void;
  setTextBlockHeights: (heights: Map<string, number>) => void;
  setTextViewportWidth: (pixels: number) => void;

  selectionCuts: Cut[];
  inkClipboard: SpatialItem[];
  editSelection: (edit: InkEdit | 'copy' | 'paste' | 'duplicate') => void;
  lassoMode: 'partial' | 'objects' | 'rectangle';
  setSelection: (strokeIds: string[], shapeIds: string[], textBlockIds: string[], cuts?: Cut[]) => void;
  clearSelection: () => void;
  insertSpace: (y: number, height: number) => void;
  moveSelectedItems: (dx: number, dy: number) => void;
  commitMoveItems: (
    prevStrokes: Stroke[],
    prevShapes: ShapeObject[],
    prevTextBlocks: TextBlock[]
  ) => void;
  deleteSelectedItems: () => void;

  flushSave: (targetPageId?: string) => Promise<void>;
  flushAllSaves: () => Promise<void>;
  getUnsavedPageIds: () => string[];
  getEditRevision: () => number;
  beginInteraction: () => void;
  endInteraction: () => void;
  triggerAutosave: () => void;
}

export const useCanvasStore = create<CanvasState>((set, get) => {
  let pageLoadSequence = 0;
  let editSequence = 0;
  let interactionPageId: string | null = null;
  let viewportWidth = 0;
  // Keep one command per editing session. A different command, undo, redo or a
  // page change always ends the session. Individual input events still persist.
  let typing: { id: string; after: TextBlock | null } | null = null;
  globalCommandStack.subscribe(() => { typing = null; });
  const spatialIndex = new SpatialIndex();

  /**
   * Принудительное атомарное сохранение diff-изменений страницы.
   * Дожидается завершения предыдущей операции сохранения для этой страницы.
   */
  const flushSave = async (targetPageId?: string): Promise<void> => {
    const pageId = targetPageId || get().currentPageId;
    if (!pageId) return;

    // Сбрасываем ожидающий таймер debounce
    const timer = saveTimers.get(pageId);
    if (timer) {
      clearTimeout(timer);
      saveTimers.delete(pageId);
    }
    const maxTimer = maxSaveTimers.get(pageId);
    if (maxTimer) { clearTimeout(maxTimer); maxSaveTimers.delete(pageId); }

    // Если прямо сейчас идет сохранение этой страницы — дожидаемся
    while (pendingSaves.has(pageId)) await pendingSaves.get(pageId);

    const dirty = pageDirtyMap.get(pageId);
    if (!dirty) {
      return;
    }

    // Извлекаем текущий срез изменений и сбрасываем dirty
    pageDirtyMap.delete(pageId);

    const performSave = async () => {
      set({ saveStatus: 'saving', saveError: null });
      try {
        if (dirty.fullSync) {
          if (get().currentPageId !== pageId) throw new Error('Не удалось сохранить снимок другой страницы');
          const { strokes, shapes, textBlocks, camera, background } = get();
          await savePageFull(pageId, { strokes, shapes, textBlocks, camera, background });
        } else {
          const diff: PageDiff = {};
          if (dirty.strokesPut.size > 0 || dirty.strokesDelete.size > 0) {
            diff.strokes = {
              put: dirty.strokesPut.size > 0 ? Array.from(dirty.strokesPut.values()) : undefined,
              deleteIds: dirty.strokesDelete.size > 0 ? Array.from(dirty.strokesDelete) : undefined,
            };
          }
          if (dirty.shapesPut.size > 0 || dirty.shapesDelete.size > 0) {
            diff.shapes = {
              put: dirty.shapesPut.size > 0 ? Array.from(dirty.shapesPut.values()) : undefined,
              deleteIds: dirty.shapesDelete.size > 0 ? Array.from(dirty.shapesDelete) : undefined,
            };
          }
          if (dirty.textBlocksPut.size > 0 || dirty.textBlocksDelete.size > 0) {
            diff.textBlocks = {
              put: dirty.textBlocksPut.size > 0 ? Array.from(dirty.textBlocksPut.values()) : undefined,
              deleteIds: dirty.textBlocksDelete.size > 0 ? Array.from(dirty.textBlocksDelete) : undefined,
            };
          }
          if (dirty.metadata) {
            diff.metadata = dirty.metadata;
          }

          // Выполняем запись только если есть реальные изменения
          if (diff.strokes || diff.shapes || diff.textBlocks || diff.metadata) {
            await savePageDiff(pageId, diff);
          }
        }
      } catch (err) {
        restoreDirty(pageId, dirty);
        set({ saveStatus: 'error', saveError: 'Не удалось сохранить заметку на устройстве. Правки остаются в памяти — повторите сохранение.' });
        console.error(`Ошибка сохранения страницы ${pageId} в IndexedDB:`, err);
        throw err;
      }
    };

    // An empty diff completes without awaiting storage. Run cleanup in a
    // microtask so the entry always exists before we try to remove it.
    const savePromise = performSave().finally(() => {
      pendingSaves.delete(pageId);
      if (get().saveStatus !== 'error') set({ saveStatus: pendingSaves.size ? 'saving' : pageDirtyMap.size ? 'unsaved' : 'saved' });
    });
    pendingSaves.set(pageId, savePromise);
    await savePromise;
  };

  /**
   * Отложенное планирование сохранения страницы (debounce 400 мс).
   * Захватывает конкретный pageId, защищая от гонок при переключении страниц.
   */
  const scheduleSave = (targetPageId?: string) => {
    editSequence++;
    const pageId = targetPageId || get().currentPageId;
    if (!pageId) return;

    if (get().saveStatus !== 'error' && get().saveStatus !== 'unsaved') set({ saveStatus: 'unsaved' });

    const existingTimer = saveTimers.get(pageId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const newTimer = setTimeout(() => {
      saveTimers.delete(pageId);
      void flushSave(pageId).catch(() => {});
    }, 400);

    saveTimers.set(pageId, newTimer);
    if (!maxSaveTimers.has(pageId)) maxSaveTimers.set(pageId, setTimeout(() => {
      maxSaveTimers.delete(pageId);
      void flushSave(pageId).catch(() => {});
    }, 2000));
  };

  const placeTextBlock = (block: TextBlock): TextBlock => {
    if (!viewportWidth || viewportWidth > 680) return block;
    const { x, zoom } = get().camera;
    const padding = 12;
    const left = x + (padding - viewportWidth / 2) / zoom;
    const right = x + (viewportWidth / 2 - padding) / zoom;
    const minWidth = Math.min(block.width, 160 / zoom, right - left);
    const start = Math.ceil(Math.max(left, Math.min(block.x, right - minWidth)));
    const width = Math.max(24, Math.min(block.width, Math.floor(right - start)));
    return { ...block, x: start, width };
  };

  // Updating an existing text session changes just its content. Position and
  // width may have been modified independently of that command.
  const applyText = (id: string, value: TextBlock | null) => {
    const { currentPageId, textBlocks, selectedTextBlockIds } = get();
    if (!currentPageId || (value && value.pageId !== currentPageId)) return;
    const exists = textBlocks.some(block => block.id === id);
    if (value && exists) {
      get().updateTextBlock(id, { contentHTML: value.contentHTML });
      return;
    }
    if (!value && !exists) return;
    const dirty = getOrCreateDirty(currentPageId);
    if (value) {
      recordAssetHistory([value]);
      set({ textBlocks: [...textBlocks, value] });
      dirty.textBlocksPut.set(id, value);
      dirty.textBlocksDelete.delete(id);
    } else {
      set({
        textBlocks: textBlocks.filter(block => block.id !== id),
        selectedTextBlockIds: selectedTextBlockIds.filter(selected => selected !== id),
      });
      dirty.textBlocksDelete.add(id);
      dirty.textBlocksPut.delete(id);
    }
    scheduleSave(currentPageId);
  };

  const textCommand = (id: string, before: TextBlock | null, after: TextBlock | null, description: string) => {
    const edit = { id, after };
    globalCommandStack.execute({
      execute: () => applyText(id, edit.after),
      undo: () => {
        // A newly inserted block may also have been changed by a direct tool
        // update. Restore its last real state on redo, never the empty template.
        if (!before) edit.after = get().textBlocks.find(block => block.id === id) ?? edit.after;
        applyText(id, before);
      },
      description,
    });
    return edit;
  };

  // Ink and shape changes share one page diff, including conversions between stores.
  const replaceInk = (remove: SpatialItem[], add: SpatialItem[]) => {
    const { currentPageId, strokes, shapes } = get();
    if (!currentPageId || (!remove.length && !add.length)) return;
    const dirty = getOrCreateDirty(currentPageId);
    const removed = new Set(remove.map(item => item.id));
    const nextStrokes = strokes.filter(s => !removed.has(s.id));
    const nextShapes = shapes.filter(s => !removed.has(s.id));
    for (const item of remove) {
      spatialIndex.remove(item.id);
      if ('points' in item) {
        dirty.strokesPut.delete(item.id);
        dirty.strokesDelete.add(item.id);
      } else {
        dirty.shapesPut.delete(item.id);
        dirty.shapesDelete.add(item.id);
      }
    }
    for (const item of add) {
      spatialIndex.insert(item);
      if ('points' in item) {
        nextStrokes.push(item);
        dirty.strokesDelete.delete(item.id);
        dirty.strokesPut.set(item.id, item);
      } else {
        nextShapes.push(item);
        dirty.shapesDelete.delete(item.id);
        dirty.shapesPut.set(item.id, item);
      }
    }
    set({ strokes: nextStrokes, shapes: nextShapes });
    scheduleSave(currentPageId);
  };

  const inkChange = (strokes: Stroke[], shapes: ShapeObject[]) => {
    const state = get();
    const before = new Set<SpatialItem>([...strokes, ...shapes]);
    const after = new Set<SpatialItem>([...state.strokes, ...state.shapes]);
    const removed = [...before].filter(item => !after.has(item));
    const added = [...after].filter(item => !before.has(item));
    if (!removed.length && !added.length) return null;
    const pageId = state.currentPageId;
    const apply = (remove: SpatialItem[], add: SpatialItem[]) => {
      if (get().currentPageId !== pageId) return;
      get().clearSelection();
      replaceInk(remove, add);
    };
    return { execute: () => apply(removed, added), undo: () => apply(added, removed) };
  };

  return {
    markerOnly: false,
    replaceInk,
    commitErase: (strokes, shapes) => {
      const change = inkChange(strokes, shapes);
      if (change) globalCommandStack.record({ ...change, description: 'Стирание ластиком' });
    },
    canUndo: false,
    canRedo: false,
    undo: () => globalCommandStack.undo(),
    redo: () => globalCommandStack.redo(),

    drawWithTouch: localStorage.getItem('notes_draw_with_touch') !== 'false',
    setDrawWithTouch: (drawWithTouch) => {
      try {
        localStorage.setItem('notes_draw_with_touch', String(drawWithTouch));
      } catch {
        // ignore
      }
      set({ drawWithTouch });
    },
    toggleDrawWithTouch: () => {
      const next = !get().drawWithTouch;
      try {
        localStorage.setItem('notes_draw_with_touch', String(next));
      } catch {
        // ignore
      }
      set({ drawWithTouch: next });
    },

    activeTool: 'pen',
    ...(readPen('notes_pen') ?? {
      penColor: '#201f1e', penWidth: 1.5, smoothing: 40, pressureStrength: 0, straighten: true,
    }),
    setPenOptions: options => {
      const { penWidth, penColor, smoothing, pressureStrength, straighten } = get();
      const next = { penWidth, penColor, smoothing, pressureStrength, straighten, ...options };
      try { localStorage.setItem('notes_pen', JSON.stringify(next)); } catch { /* session only */ }
      set(next);
    },
    penCursorStyle: (localStorage.getItem('notes_cursor_style') as PenCursorStyle) || 'crosshair',
    setPenCursorStyle: (penCursorStyle) => {
      try {
        localStorage.setItem('notes_cursor_style', penCursorStyle);
      } catch {
        // ignore
      }
      set({ penCursorStyle });
    },
    rightClickAction: (localStorage.getItem('notes_right_click_action') as RightClickAction) || 'point-eraser',
    setRightClickAction: (rightClickAction) => {
      try {
        localStorage.setItem('notes_right_click_action', rightClickAction);
      } catch {
        // ignore
      }
      set({ rightClickAction });
    },
    eraserSize: Number(localStorage.getItem('notes_eraser_size')) || 16,
    setEraserSize: (eraserSize) => {
      try {
        localStorage.setItem('notes_eraser_size', String(eraserSize));
      } catch {
        // ignore
      }
      set({ eraserSize });
    },
    quickColors: ['#201f1e', '#0078d4', '#107c41', '#d83b01', '#7719aa'],
    setQuickColors: (quickColors) => set({ quickColors }),
    updateQuickColor: (index, color) =>
      set((state) => {
        const next = [...state.quickColors];
        next[index] = color;
        return { quickColors: next };
      }),

    highlighterColor: /^#[0-9a-f]{6}$/i.test(localStorage.getItem('notes_marker_color') || '') ? localStorage.getItem('notes_marker_color')! : '#fff176',
    highlighterWidth: Math.min(50, Math.max(.5, Number(localStorage.getItem('notes_marker_width')) || 20)),
    markerStraight: localStorage.getItem('notes_marker_straight') === 'true',
    markerTip: localStorage.getItem('notes_marker_tip') === 'flat' ? 'flat' : 'round',
    markerOpacity: Math.min(.9, Math.max(.1, Number(localStorage.getItem('notes_marker_opacity')) || .35)),
    recognizeShapes: localStorage.getItem('notes_recognize')==='true',
    guide: null,
    drawing: initialDrawing,
    shapeType: 'rect',
    shapeColor: '#201f1e',
    shapeWidth: 2,

    camera: { x: 0, y: 0, zoom: 1 },
    background: 'grid-small',

    currentPageId: 'page-default',
    strokes: [],
    shapes: [],
    textBlocks: [],
    textBlockHeights: {},
    setTextViewportWidth: pixels => { viewportWidth = pixels; },
    setTextBlockHeight: (id, height) => get().setTextBlockHeights(new Map([[id, height]])),
    setTextBlockHeights: heights => set(state => {
      let next: Record<string, number> | undefined;
      for (const [id, height] of heights) {
        if (state.textBlockHeights[id] === height) continue;
        next ??= { ...state.textBlockHeights };
        next[id] = height;
      }
      return next ? { textBlockHeights: next } : state;
    }),

    selectionCuts: [],
    lassoMode: 'partial',
    inkClipboard: [],
    selectedStrokeIds: [],
    selectedShapeIds: [],
    selectedTextBlockIds: [],

    spatialIndex,
    saveStatus: 'saved',
    saveError: null,

    setActiveTool: (tool) => {
      if (get().activeTool !== tool) set({ activeTool: tool, guide: tool === 'pen' ? get().guide : null });
      if (tool !== 'cursor' && tool !== 'lasso') {
        get().clearSelection();
      }
    },
    setPenColor: penColor => get().setPenOptions({ penColor }),
    setPenWidth: penWidth => get().setPenOptions({ penWidth }),
    setHighlighterColor: (color) => set({ highlighterColor: color }),
    setHighlighterWidth: (width) => set({ highlighterWidth: width }),
    setShapeType: (shapeType) => set({ shapeType }),
    setShapeColor: (shapeColor) => set({ shapeColor }),
    setShapeWidth: (shapeWidth) => set({ shapeWidth }),

    setCamera: (cameraOrFn) => {
      const previous = get().camera;
      const next = typeof cameraOrFn === 'function' ? cameraOrFn(previous) : cameraOrFn;
      if (previous.x === next.x && previous.y === next.y && previous.zoom === next.zoom) return;
      set((state) => {
        const newCamera = next;
        const pageId = state.currentPageId;
        if (pageId) {
          const d = getOrCreateDirty(pageId);
          d.metadata = { ...d.metadata, camera: newCamera };
          scheduleSave(pageId);
        }
        return { camera: newCamera };
      });
    },

    setBackground: (background) => {
      if (get().background === background) return;
      set((state) => {
        const pageId = state.currentPageId;
        if (pageId) {
          const d = getOrCreateDirty(pageId);
          d.metadata = { ...d.metadata, background };
          scheduleSave(pageId);
        }
        return { background };
      });
    },

    loadPage: async (pageId: string | null, initialCamera?: Camera, initialBg?: CanvasBackground) => {
      const sequence = ++pageLoadSequence;
      const prevPageId = get().currentPageId;
      // Finish the in-progress gesture on its original page before saving it.
      finishPageInteraction();
      if (prevPageId) {
        // Принудительно сохраняем предыдущую страницу до переключения
        await flushSave(prevPageId);
      }

      const editsBeforeLoad = editSequence;
      const { strokes, shapes, textBlocks } = pageId
        ? await loadPageData(pageId)
        : { strokes: [], shapes: [], textBlocks: [] };
      if (sequence === pageLoadSequence && get().currentPageId === prevPageId) finishPageInteraction();
      if (sequence !== pageLoadSequence || get().currentPageId !== prevPageId) {
        throw new Error('Загрузка страницы заменена новым переходом');
      }
      if (editSequence !== editsBeforeLoad || prevPageId && (pageDirtyMap.has(prevPageId) || pendingSaves.has(prevPageId))) {
        throw new Error('Во время загрузки появились новые правки. Повторите переход после сохранения.');
      }

      globalCommandStack.clear();
      resetAssetHistory(textBlocks);
      spatialIndex.sync([...strokes, ...shapes]);

      set({
        currentPageId: pageId,
        guide: null,
        inkClipboard: [],
        strokes,
        shapes,
        textBlocks,
        textBlockHeights: {},
        selectionCuts: [],
        selectedStrokeIds: [],
        selectedShapeIds: [],
        selectedTextBlockIds: [],
        camera: initialCamera ?? { x: 260, y: 150, zoom: 1 },
        background: initialBg ?? 'grid-small',
        saveStatus: pageDirtyMap.size ? 'unsaved' : pendingSaves.size ? 'saving' : 'saved',
        saveError: null,
        canUndo: false,
        canRedo: false,
      });
    },

    addStroke: (stroke) => {
      const pageId = get().currentPageId;
      if (!pageId || stroke.pageId !== pageId) return;
      globalCommandStack.execute({
        execute: () => {
          set((state) => {
            if (state.strokes.some((s) => s.id === stroke.id)) return state;
            return { strokes: [...state.strokes, stroke] };
          });
          spatialIndex.insert(stroke);
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            d.strokesPut.set(stroke.id, stroke);
            d.strokesDelete.delete(stroke.id);
            scheduleSave(pageId);
          }
        },
        undo: () => {
          set((state) => {
            const nextStrokes = state.strokes.filter((s) => s.id !== stroke.id);
            spatialIndex.sync([...nextStrokes, ...state.shapes]);
            return { strokes: nextStrokes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            d.strokesDelete.add(stroke.id);
            d.strokesPut.delete(stroke.id);
            scheduleSave(pageId);
          }
        },
        description: 'Добавление штриха',
      });
    },

    removeStroke: (strokeId) => {
      get().deleteStrokes([strokeId]);
    },

    deleteStrokes: (strokeIds) => {
      if (strokeIds.length === 0) return;
      const idsSet = new Set(strokeIds);
      const deletedStrokes = get().strokes.filter((s) => idsSet.has(s.id));
      if (deletedStrokes.length === 0) return;
      const pageId = get().currentPageId;

      globalCommandStack.execute({
        execute: () => {
          set((state) => {
            const nextStrokes = state.strokes.filter((s) => !idsSet.has(s.id));
            spatialIndex.sync([...nextStrokes, ...state.shapes]);
            return { strokes: nextStrokes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            for (const id of strokeIds) {
              d.strokesDelete.add(id);
              d.strokesPut.delete(id);
            }
            scheduleSave(pageId);
          }
        },
        undo: () => {
          set((state) => {
            const nextStrokes = [...state.strokes, ...deletedStrokes];
            spatialIndex.sync([...nextStrokes, ...state.shapes]);
            return { strokes: nextStrokes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            for (const s of deletedStrokes) {
              d.strokesPut.set(s.id, s);
              d.strokesDelete.delete(s.id);
            }
            scheduleSave(pageId);
          }
        },
        description: 'Удаление штрихов',
      });
    },

    deleteStrokesSilent: (strokeIds) => {
      if (strokeIds.length === 0) return;
      const idsSet = new Set(strokeIds);
      const deletedStrokes = get().strokes.filter((s) => idsSet.has(s.id));
      if (deletedStrokes.length === 0) return;
      const pageId = get().currentPageId;

      set((state) => {
        const nextStrokes = state.strokes.filter((s) => !idsSet.has(s.id));
        spatialIndex.sync([...nextStrokes, ...state.shapes]);
        return { strokes: nextStrokes };
      });
      if (pageId) {
        const d = getOrCreateDirty(pageId);
        for (const id of strokeIds) {
          d.strokesDelete.add(id);
          d.strokesPut.delete(id);
        }
        scheduleSave(pageId);
      }
    },

    replaceStrokes: (replacements: Map<string, Stroke[]>) => {
      const pageId = get().currentPageId;
      const previousStrokes = get().strokes.filter((s) => replacements.has(s.id));
      if (previousStrokes.length === 0) return;

      globalCommandStack.execute({
        execute: () => {
          set((state) => {
            const nextStrokes: Stroke[] = [];
            for (const s of state.strokes) {
              if (replacements.has(s.id)) {
                const parts = replacements.get(s.id)!;
                nextStrokes.push(...parts);
              } else {
                nextStrokes.push(s);
              }
            }
            spatialIndex.sync([...nextStrokes, ...state.shapes]);
            return { strokes: nextStrokes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            for (const [oldId, parts] of replacements.entries()) {
              d.strokesDelete.add(oldId);
              d.strokesPut.delete(oldId);
              for (const p of parts) {
                d.strokesPut.set(p.id, p);
                d.strokesDelete.delete(p.id);
              }
            }
            scheduleSave(pageId);
          }
        },
        undo: () => {
          set((state) => {
            const newPartIds = new Set<string>();
            for (const parts of replacements.values()) {
              for (const p of parts) newPartIds.add(p.id);
            }
            const filtered = state.strokes.filter((s) => !newPartIds.has(s.id));
            const restored = [...filtered, ...previousStrokes];
            spatialIndex.sync([...restored, ...state.shapes]);
            return { strokes: restored };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            for (const [oldId, parts] of replacements.entries()) {
              const original = previousStrokes.find((s) => s.id === oldId);
              if (original) {
                d.strokesPut.set(oldId, original);
                d.strokesDelete.delete(oldId);
              }
              for (const p of parts) {
                d.strokesDelete.add(p.id);
                d.strokesPut.delete(p.id);
              }
            }
            scheduleSave(pageId);
          }
        },
        description: 'Точечный ластик',
      });
    },

    replaceStrokesSilent: (replacements: Map<string, Stroke[]>) => {
      const pageId = get().currentPageId;
      const previousStrokes = get().strokes.filter((s) => replacements.has(s.id));
      if (previousStrokes.length === 0) return;

      set((state) => {
        const nextStrokes: Stroke[] = [];
        for (const s of state.strokes) {
          if (replacements.has(s.id)) {
            const parts = replacements.get(s.id)!;
            nextStrokes.push(...parts);
          } else {
            nextStrokes.push(s);
          }
        }
        spatialIndex.sync([...nextStrokes, ...state.shapes]);
        return { strokes: nextStrokes };
      });
      if (pageId) {
        const d = getOrCreateDirty(pageId);
        for (const [oldId, parts] of replacements.entries()) {
          d.strokesDelete.add(oldId);
          d.strokesPut.delete(oldId);
          for (const p of parts) {
            d.strokesPut.set(p.id, p);
            d.strokesDelete.delete(p.id);
          }
        }
        scheduleSave(pageId);
      }
    },

    restoreStrokesWithDirty: (strokes: Stroke[]) => {
      const pageId = get().currentPageId;
      const currentStrokes = get().strokes;
      const nextStrokeIds = new Set(strokes.map((s) => s.id));
      const removedIds = currentStrokes.filter((s) => !nextStrokeIds.has(s.id)).map((s) => s.id);

      set({ strokes });
      spatialIndex.sync([...strokes, ...get().shapes]);
      if (pageId) {
        const d = getOrCreateDirty(pageId);
        for (const s of strokes) {
          d.strokesPut.set(s.id, s);
          d.strokesDelete.delete(s.id);
        }
        for (const id of removedIds) {
          d.strokesDelete.add(id);
          d.strokesPut.delete(id);
        }
        scheduleSave(pageId);
      }
    },

    addShape: (shape) => {
      const pageId = get().currentPageId;
      if (!pageId || shape.pageId !== pageId) return;
      globalCommandStack.execute({
        execute: () => {
          set((state) => {
            if (state.shapes.some((s) => s.id === shape.id)) return state;
            return { shapes: [...state.shapes, shape] };
          });
          spatialIndex.insert(shape);
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            d.shapesPut.set(shape.id, shape);
            d.shapesDelete.delete(shape.id);
            scheduleSave(pageId);
          }
        },
        undo: () => {
          set((state) => {
            const nextShapes = state.shapes.filter((s) => s.id !== shape.id);
            spatialIndex.sync([...state.strokes, ...nextShapes]);
            return { shapes: nextShapes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            d.shapesDelete.add(shape.id);
            d.shapesPut.delete(shape.id);
            scheduleSave(pageId);
          }
        },
        description: 'Добавление фигуры',
      });
    },

    removeShape: (shapeId) => {
      const targetShape = get().shapes.find((s) => s.id === shapeId);
      if (!targetShape) return;
      const pageId = get().currentPageId;

      globalCommandStack.execute({
        execute: () => {
          set((state) => {
            const nextShapes = state.shapes.filter((s) => s.id !== shapeId);
            spatialIndex.sync([...state.strokes, ...nextShapes]);
            return { shapes: nextShapes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            d.shapesDelete.add(shapeId);
            d.shapesPut.delete(shapeId);
            scheduleSave(pageId);
          }
        },
        undo: () => {
          set((state) => {
            const nextShapes = [...state.shapes, targetShape];
            spatialIndex.sync([...state.strokes, ...nextShapes]);
            return { shapes: nextShapes };
          });
          if (pageId) {
            const d = getOrCreateDirty(pageId);
            d.shapesPut.set(targetShape.id, targetShape);
            d.shapesDelete.delete(targetShape.id);
            scheduleSave(pageId);
          }
        },
        description: 'Удаление фигуры',
      });
    },

    deleteShapesSilent: (shapeIds) => {
      if (shapeIds.length === 0) return;
      const idsSet = new Set(shapeIds);
      const deletedShapes = get().shapes.filter((s) => idsSet.has(s.id));
      if (deletedShapes.length === 0) return;
      const pageId = get().currentPageId;

      set((state) => {
        const nextShapes = state.shapes.filter((s) => !idsSet.has(s.id));
        spatialIndex.sync([...state.strokes, ...nextShapes]);
        return { shapes: nextShapes };
      });
      if (pageId) {
        const d = getOrCreateDirty(pageId);
        for (const id of shapeIds) {
          d.shapesDelete.add(id);
          d.shapesPut.delete(id);
        }
        scheduleSave(pageId);
      }
    },

    restoreShapesWithDirty: (shapes: ShapeObject[]) => {
      const pageId = get().currentPageId;
      const currentShapes = get().shapes;
      const nextShapeIds = new Set(shapes.map((s) => s.id));
      const removedIds = currentShapes.filter((s) => !nextShapeIds.has(s.id)).map((s) => s.id);

      set({ shapes });
      spatialIndex.sync([...get().strokes, ...shapes]);
      if (pageId) {
        const d = getOrCreateDirty(pageId);
        for (const s of shapes) {
          d.shapesPut.set(s.id, s);
          d.shapesDelete.delete(s.id);
        }
        for (const id of removedIds) {
          d.shapesDelete.add(id);
          d.shapesPut.delete(id);
        }
        scheduleSave(pageId);
      }
    },

    updateSelectedShapesColor: (color: string) => {
      const { selectedShapeIds, shapes, currentPageId } = get();
      if (!selectedShapeIds.length) return;
      const idSet = new Set(selectedShapeIds);
      const prevShapes = [...shapes];
      const updatedShapes = shapes.map((sh) => {
        if (!idSet.has(sh.id)) return sh;
        return {
          ...sh,
          style: {
            ...sh.style,
            color,
          },
        };
      });

      globalCommandStack.execute({
        execute: () => {
          spatialIndex.sync([...get().strokes, ...updatedShapes]);
          set({ shapes: updatedShapes });
          if (currentPageId) {
            const d = getOrCreateDirty(currentPageId);
            for (const sh of updatedShapes) {
              if (idSet.has(sh.id)) d.shapesPut.set(sh.id, sh);
            }
            scheduleSave(currentPageId);
          }
        },
        undo: () => {
          spatialIndex.sync([...get().strokes, ...prevShapes]);
          set({ shapes: prevShapes });
          if (currentPageId) {
            const d = getOrCreateDirty(currentPageId);
            for (const sh of prevShapes) {
              if (idSet.has(sh.id)) d.shapesPut.set(sh.id, sh);
            }
            scheduleSave(currentPageId);
          }
        },
        description: 'Изменение цвета фигуры',
      });
    },

    addTextBlock: block => {
      if (!get().currentPageId || block.pageId !== get().currentPageId || get().textBlocks.some(b => b.id === block.id)) return;
      const edit = textCommand(block.id, null, placeTextBlock(block), 'Добавить заметку');
      if (!block.contentHTML) typing = edit;
    },

    editText: (id, html, finish = false) => {
      const current = get().textBlocks.find(block => block.id === id);
      if (!current) return;
      if (current.contentHTML !== html) {
        const after = html === null ? null : { ...current, contentHTML: html };
        if (typing?.id === id) {
          typing.after = after;
          applyText(id, after);
        } else {
          typing = textCommand(id, current, after, 'Редактировать текст');
        }
      }
      if (finish && typing?.id === id) typing = null;
    },

    updateTextBlock: (id, updates) => {
      const { currentPageId, textBlocks } = get();
      const index = textBlocks.findIndex(block => block.id === id);
      if (!currentPageId || index < 0) return;
      const previous = textBlocks[index];
      if ((Object.keys(updates) as (keyof TextBlock)[]).every(key => previous[key] === updates[key])) return;

      const updated = { ...previous, ...updates };
      if (updates.contentHTML !== undefined) recordAssetHistory([updated]);
      const next = textBlocks.slice();
      next[index] = updated;
      set({ textBlocks: next });
      const dirty = getOrCreateDirty(currentPageId);
      dirty.textBlocksPut.set(id, updated);
      dirty.textBlocksDelete.delete(id);
      scheduleSave(currentPageId);
    },

    updateTextBlockWithHistory: (id, updates, description = 'Изменение заметки') => {
      const previous = get().textBlocks.find(block => block.id === id);
      if (!previous) return;
      const original = Object.fromEntries((Object.keys(updates) as (keyof TextBlock)[])
        .map(key => [key, previous[key]]));
      globalCommandStack.execute({
        execute: () => get().updateTextBlock(id, updates),
        undo: () => get().updateTextBlock(id, original),
        description,
      });
    },

    removeTextBlock: id => {
      const current = get().textBlocks.find(block => block.id === id);
      if (current) textCommand(id, current, null, 'Удалить текстовый блок');
    },

    editSelection: edit => {
      const state = get();
      if (!state.currentPageId || (edit !== 'paste' && state.selectedTextBlockIds.length)) return;
      const ids = new Set([...state.selectedStrokeIds, ...state.selectedShapeIds]);
      const whole: SpatialItem[] = [...state.strokes, ...state.shapes].filter(s => ids.has(s.id));
      const cuts = state.selectionCuts;
      const items = edit === 'paste' ? state.inkClipboard : [...whole, ...cuts.flatMap(cut => cut.inside)];
      if (!items.length) return;
      if (edit === 'copy') {
        set({ inkClipboard: items });
        return;
      }
      const copy = edit === 'paste' || edit === 'duplicate';
      const removed = copy ? [] : [...whole, ...cuts.map(cut => cut.source)];
      const result = transformInk(items, copy ? { offset: 20 / state.camera.zoom } : edit);
      if (copy) {
        const groups = new Map<string, string>();
        for (const item of result) {
          item.id = ('points' in item ? 'stroke-' : 'shape-') + crypto.randomUUID();
          item.createdAt = Date.now();
          if (item.groupId) {
            if (!groups.has(item.groupId)) groups.set(item.groupId, crypto.randomUUID());
            item.groupId = groups.get(item.groupId);
          }
        }
      }
      const added = copy ? result : [...result, ...cuts.flatMap(cut => cut.outside)];
      const strokeIds = result.filter(s => 'points' in s).map(s => s.id);
      const shapeIds = result.filter(s => 'type' in s).map(s => s.id);
      globalCommandStack.execute({
        description: copy ? 'Копирование рисунка' : 'Изменение выделения',
        execute: () => {
          replaceInk(removed, added);
          get().setSelection(strokeIds, shapeIds, []);
        },
        undo: () => {
          replaceInk(added, removed);
          get().clearSelection();
        },
      });
    },

    setSelection: (strokeIds, shapeIds, textBlockIds, cuts = []) => {
      const state = get();
      if (!cuts.length && (state.activeTool === 'cursor' || (state.activeTool === 'lasso' && state.lassoMode === 'objects')) && (strokeIds.length || shapeIds.length)) {
        const ids = new Set([...strokeIds, ...shapeIds]);
        const groups = new Set([...state.strokes, ...state.shapes].filter(s => s.groupId && ids.has(s.id)).map(s => s.groupId));
        if (groups.size) {
          const included = (s: SpatialItem) => ids.has(s.id) || (!!s.groupId && groups.has(s.groupId));
          strokeIds = state.strokes.filter(included).map(s => s.id);
          shapeIds = state.shapes.filter(included).map(s => s.id);
        }
      }
      const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);
      if (!cuts.length && !state.selectionCuts.length && same(state.selectedStrokeIds, strokeIds) && same(state.selectedShapeIds, shapeIds) && same(state.selectedTextBlockIds, textBlockIds)) return;
      set({
        selectionCuts: cuts,
        selectedStrokeIds: strokeIds,
        selectedShapeIds: shapeIds,
        selectedTextBlockIds: textBlockIds,
      });
    },

    clearSelection: () => {
      const state = get();
      if (!state.selectedStrokeIds.length && !state.selectedShapeIds.length && !state.selectedTextBlockIds.length) return;
      set({
        selectionCuts: [],
        selectedStrokeIds: [],
        selectedShapeIds: [],
        selectedTextBlockIds: [],
      });
    },

    insertSpace: (y, height) => {
      if (!Number.isFinite(y) || !Number.isFinite(height) || height <= 0) return;
      const s = get();
      const fixed = new Set([...s.strokes,...s.shapes].filter(item=>item.bounds.minY<y).map(item=>item.groupId));
      const below = (item: SpatialItem) => item.bounds.minY >= y && (!item.groupId || !fixed.has(item.groupId));
      s.setSelection(s.strokes.filter(below).map(item=>item.id),s.shapes.filter(below).map(item=>item.id),
        s.textBlocks.filter(tb=>tb.y>=y).map(tb=>tb.id));
      s.moveSelectedItems(0,height);
      s.commitMoveItems(s.strokes,s.shapes,s.textBlocks);
      s.clearSelection();
    },

    moveSelectedItems: (dx, dy) => {
      if (dx === 0 && dy === 0) return;
      // Selection is virtual up to the first nonzero drag. Its preview IDs
      // become real stroke IDs in the same gesture as the move.
      const cuts = get().selectionCuts;
      if (cuts.length) {
        set({ selectionCuts: [] });
        replaceInk(cuts.map(cut => cut.source), cuts.flatMap(cut => [...cut.outside, ...cut.inside]));
      }
      const { selectedStrokeIds, selectedShapeIds, selectedTextBlockIds } = get();
      if (!selectedStrokeIds.length && !selectedShapeIds.length && !selectedTextBlockIds.length) return;

      const strokeSet = new Set(selectedStrokeIds);
      const shapeSet = new Set(selectedShapeIds);
      const tbSet = new Set(selectedTextBlockIds);

      set((state) => {
        const nextStrokes = state.strokes.map((s) => {
          if (!strokeSet.has(s.id)) return s;
          const updatedPoints = s.points.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
          const moved = {
            ...s,
            points: updatedPoints,
            bounds: {
              minX: s.bounds.minX + dx,
              minY: s.bounds.minY + dy,
              maxX: s.bounds.maxX + dx,
              maxY: s.bounds.maxY + dy,
            },
          };
          spatialIndex.insert(moved);
          return moved;
        });

        const nextShapes = state.shapes.map((sh) => {
          if (!shapeSet.has(sh.id)) return sh;
          const moved = {
            ...sh,
            anchor: { ...sh.anchor, x: sh.anchor.x + dx, y: sh.anchor.y + dy },
            end: { ...sh.end, x: sh.end.x + dx, y: sh.end.y + dy },
            bounds: {
              minX: sh.bounds.minX + dx,
              minY: sh.bounds.minY + dy,
              maxX: sh.bounds.maxX + dx,
              maxY: sh.bounds.maxY + dy,
            },
          };
          spatialIndex.insert(moved);
          return moved;
        });

        const nextTextBlocks = state.textBlocks.map((tb) => {
          if (!tbSet.has(tb.id)) return tb;
          return { ...tb, x: tb.x + dx, y: tb.y + dy };
        });


        return {
          strokes: nextStrokes,
          shapes: nextShapes,
          textBlocks: nextTextBlocks,
        };
      });

      const pageId = get().currentPageId;
      if (pageId) {
        const d = getOrCreateDirty(pageId);
        for (const s of get().strokes) {
          if (strokeSet.has(s.id)) d.strokesPut.set(s.id, s);
        }
        for (const sh of get().shapes) {
          if (shapeSet.has(sh.id)) d.shapesPut.set(sh.id, sh);
        }
        for (const tb of get().textBlocks) {
          if (tbSet.has(tb.id)) d.textBlocksPut.set(tb.id, tb);
        }
        scheduleSave(pageId);
      }
    },

    commitMoveItems: (prevStrokes, prevShapes, prevTextBlocks) => {
      const state = get();
      const pageId = state.currentPageId;
      // Keep only changed records in history, never full-page snapshots.
      const changed = <T extends { id: string }>(previous: T[], current: T[]) => {
        const old = new Map(previous.map(item => [item.id, item]));
        const after = current.filter(item => old.has(item.id) && old.get(item.id) !== item);
        return { before: after.map(item => old.get(item.id)!), after };
      };
      const split = prevStrokes.length !== state.strokes.length || prevShapes.length !== state.shapes.length;
      const fragments = split ? inkChange(prevStrokes, prevShapes) : null;
      const strokeChanges = changed(prevStrokes, state.strokes);
      const shapeChanges = changed(prevShapes, state.shapes);
      const textChanges = changed(prevTextBlocks, state.textBlocks);
      const strokePosition = ({ id, points, bounds }: Stroke) => ({ id, points, bounds });
      const shapePosition = ({ id, anchor, end, bounds }: ShapeObject) => ({ id, anchor, end, bounds });
      const textPosition = ({ id, x, y }: TextBlock) => ({ id, x, y });
      const strokes = { before: strokeChanges.before.map(strokePosition), after: strokeChanges.after.map(strokePosition) };
      const shapes = { before: shapeChanges.before.map(shapePosition), after: shapeChanges.after.map(shapePosition) };
      const text = { before: textChanges.before.map(textPosition), after: textChanges.after.map(textPosition) };
      if (!fragments && !strokes.after.length && !shapes.after.length && !text.after.length) return;
      const apply = (
        nextStrokes: Pick<Stroke, 'id' | 'points' | 'bounds'>[],
        nextShapes: Pick<ShapeObject, 'id' | 'anchor' | 'end' | 'bounds'>[],
        nextText: Pick<TextBlock, 'id' | 'x' | 'y'>[],
      ) => {
        if (get().currentPageId !== pageId) return;
        const replace = <T extends { id: string }>(current: T[], updates: (Partial<T> & { id: string })[], index?: (item: T) => void) => {
          if (!updates.length) return current;
          const map = new Map(updates.map(item => [item.id, item]));
          return current.map(item => {
            const position = map.get(item.id);
            if (!position) return item;
            const merged = { ...item, ...position };
            index?.(merged);
            return merged;
          });
        };
        set(current => {
          return {
            strokes: replace(current.strokes, nextStrokes, item => spatialIndex.insert(item)),
            shapes: replace(current.shapes, nextShapes, item => spatialIndex.insert(item)),
            textBlocks: replace(current.textBlocks, nextText),
          };
        });
        if (pageId) {
          const d = getOrCreateDirty(pageId);
          const strokeIds = new Set(nextStrokes.map(item => item.id));
          const shapeIds = new Set(nextShapes.map(item => item.id));
          const textIds = new Set(nextText.map(item => item.id));
          for (const item of get().strokes) if (strokeIds.has(item.id)) { d.strokesPut.set(item.id, item); d.strokesDelete.delete(item.id); }
          for (const item of get().shapes) if (shapeIds.has(item.id)) { d.shapesPut.set(item.id, item); d.shapesDelete.delete(item.id); }
          for (const item of get().textBlocks) if (textIds.has(item.id)) { d.textBlocksPut.set(item.id, item); d.textBlocksDelete.delete(item.id); }
          scheduleSave(pageId);
        }
      };
      const move = (which: 'before' | 'after') => {
        if (fragments) {
          if (which === 'before') fragments.undo();
          else fragments.execute();
          if (text[which].length) apply([], [], text[which]);
        } else apply(strokes[which], shapes[which], text[which]);
      };
      globalCommandStack.record({
        execute: () => move('after'),
        undo: () => move('before'),
        description: 'Перемещение объектов',
      });
    },

    deleteSelectedItems: () => {
      const { selectedStrokeIds, selectedShapeIds, selectedTextBlockIds, strokes, shapes, textBlocks } = get();
      if (!selectedStrokeIds.length && !selectedShapeIds.length && !selectedTextBlockIds.length) return;

      const strokeSet = new Set(selectedStrokeIds);
      const shapeSet = new Set(selectedShapeIds);
      const tbSet = new Set(selectedTextBlockIds);

      const deletedStrokes = strokes.filter((s) => strokeSet.has(s.id));
      const deletedShapes = shapes.filter((sh) => shapeSet.has(sh.id));
      const deletedTextBlocks = textBlocks.filter((tb) => tbSet.has(tb.id));
      const cuts = get().selectionCuts;
      const removed = [...deletedStrokes, ...deletedShapes, ...cuts.map(cut => cut.source)];
      const remaining = cuts.flatMap(cut => cut.outside);
      globalCommandStack.execute({
        execute: () => {
          get().clearSelection();
          replaceInk(removed, remaining);
          for (const tb of deletedTextBlocks) applyText(tb.id, null);
        },
        undo: () => {
          replaceInk(remaining, removed);
          for (const tb of deletedTextBlocks) applyText(tb.id, tb);
          get().setSelection(selectedStrokeIds, selectedShapeIds, selectedTextBlockIds, cuts);
        },
        description: 'Удалить выделенное',
      });
    },

    flushSave,
    getUnsavedPageIds: () => [...new Set([...pageDirtyMap.keys(), ...pendingSaves.keys(), ...(interactionPageId ? [interactionPageId] : [])])],
    getEditRevision: () => editSequence,
    beginInteraction: () => { if (!interactionPageId) { interactionPageId = get().currentPageId; editSequence++; } },
    endInteraction: () => { if (interactionPageId) { interactionPageId = null; editSequence++; } },
    flushAllSaves: async () => {
      const ids = new Set([...pageDirtyMap.keys(), ...pendingSaves.keys()]);
      for (const id of ids) await flushSave(id);
    },
    triggerAutosave: () => { void flushSave().catch(() => {}); },
  };
});

// Синхронизация состояния canUndo / canRedo с хранилищем
globalCommandStack.subscribe(() => {
  // Undo can remove the original while only a virtual selection exists.
  const current = useCanvasStore.getState();
  if (current.selectionCuts.length) {
    const live = new Set<SpatialItem>([...current.strokes, ...current.shapes]);
    if (current.selectionCuts.some(cut => !live.has(cut.source))) current.clearSelection();
  }
  const canUndo = globalCommandStack.canUndo(), canRedo = globalCommandStack.canRedo();
  useCanvasStore.setState(state => state.canUndo === canUndo && state.canRedo === canRedo ? state : { canUndo, canRedo });
});

useCanvasStore.subscribe((s, prev) => {
  if (s.highlighterWidth === prev.highlighterWidth && s.highlighterColor === prev.highlighterColor &&
      s.markerTip === prev.markerTip && s.markerStraight === prev.markerStraight && s.markerOpacity === prev.markerOpacity) return;
  try {
    localStorage.setItem('notes_marker_width', String(s.highlighterWidth));
    localStorage.setItem('notes_marker_color', s.highlighterColor);
    localStorage.setItem('notes_marker_straight', String(s.markerStraight));
    localStorage.setItem('notes_marker_tip', s.markerTip);
    localStorage.setItem('notes_marker_opacity', String(s.markerOpacity));
  } catch { /* Session settings remain usable. */ }
});
