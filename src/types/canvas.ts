export interface Point {
  x: number;
  y: number;
  pressure: number;
  ringStart?: boolean;
  tiltX?: number;
  tiltY?: number;
  t: number;
}

export interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export type ToolType =
  | 'cursor'
  | 'lasso'
  | 'stroke-eraser'
  | 'point-eraser'
  | 'pen'
  | 'highlighter'
  | 'shape'
  | 'laser'
  | 'space'
  | 'pan';

export type ShapeType = 'line' | 'arrow' | 'rect' | 'ellipse' | 'axis' | 'triangle' | 'right-triangle' | 'polygon' | 'polyline' | 'curve' | 'arc';

export interface Stroke {
  groupId?: string;
  // Legacy ink without a path mode keeps its perfect-freehand rendering.
  pathMode?: 'polyline' | 'fill';
  dashOffset?: number;
  pressureStrength?: number;
  markerTip?: 'round' | 'flat';
  id: string;
  pageId: string;
  tool: 'pen' | 'highlighter';
  points: Point[];
  color: string;
  baseWidth: number;
  opacity: number;
  blendMode: 'source-over' | 'multiply';
  bounds: AABB;
  createdAt: number;
}

export interface ShapeObject {
  groupId?: string;
  rotation?: number;
  reflected?: boolean;
  vertices?: [number, number][];
  axisMode?: 'four-quadrant';
  id: string;
  pageId: string;
  type: ShapeType;
  anchor: Point;
  end: Point;
  style: {
    color: string;
    width: number;
    dashed?: boolean;
    filled?: boolean;
    round?: boolean;
    doubleArrow?: boolean;
    ticks?: boolean;
    bend?: number;
    sides?: number;
  };
  bounds: AABB;
  createdAt?: number;
}

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export type CanvasBackground = 'plain' | 'ruled' | 'grid-small' | 'grid-large';

export interface ViewportSize {
  w: number;
  h: number;
}

export type PenCursorStyle = 'crosshair' | 'circle';

export type RightClickAction = 'point-eraser' | 'stroke-eraser' | 'pan' | 'none';
