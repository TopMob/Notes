import { getStroke } from 'perfect-freehand';
import { Stroke } from '../../types/canvas';

// Points of committed strokes are immutable. Weak keys let the geometry disappear
// together with its page/history, without retaining old pages in a global cache.
const geometryCache = new WeakMap<Stroke['points'], {
  width: number;
  length: number;
  outline: number[][];
  path?: Path2D;
}>();

function getGeometry(stroke: Stroke) {
  const cached = geometryCache.get(stroke.points);
  if (cached && cached.width === stroke.baseWidth && cached.length === stroke.points.length) return cached;
  const outline = getStroke(stroke.points.map(p => [p.x, p.y, p.pressure]), {
    size: stroke.baseWidth,
    thinning: 0,
    smoothing: 0.6,
    streamline: 0.4,
    easing: t => t,
    simulatePressure: false,
  });
  let path: Path2D | undefined;
  if (outline.length >= 3 && typeof Path2D !== 'undefined') {
    path = new Path2D();
    path.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i++) path.lineTo(outline[i][0], outline[i][1]);
    path.closePath();
  }
  // The native path already owns its coordinates; don't also retain a JS copy.
  const geometry = { width: stroke.baseWidth, length: stroke.points.length, outline: path ? [] : outline, path };
  geometryCache.set(stroke.points, geometry);
  return geometry;
}

/**
 * Отрисовка каллиграфического штриха на Canvas 2D контексте
 */
export function drawStrokeToCanvas(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  if (!stroke.points || stroke.points.length === 0) return;

  ctx.save();
  ctx.fillStyle = stroke.color;
  ctx.strokeStyle = stroke.color;
  ctx.globalAlpha = stroke.opacity;
  if (stroke.blendMode === 'multiply') {
    ctx.globalCompositeOperation = 'multiply';
  }

  if (stroke.pathMode === 'fill') {
    ctx.beginPath();
    for (const p of stroke.points) {
      if (p.ringStart) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.fill('evenodd');
    ctx.restore();
    return;
  }
  if (stroke.dashOffset !== undefined) {
    ctx.setLineDash([8, 6]);
    ctx.lineDashOffset = stroke.dashOffset;
  }

  if (stroke.pathMode === 'polyline' && stroke.pressureStrength) {
    // Taper each segment and join with round discs in one fill.
    const radius = (p: Stroke['points'][number]) => stroke.baseWidth / 2 *
      (1 + (Math.max(0, Math.min(1, p.pressure ?? .5)) - .5) * 1.6 * stroke.pressureStrength!);
    ctx.beginPath();
    for (let i = 0; i < stroke.points.length; i++) {
      const p = stroke.points[i], q = stroke.points[i + 1], r = radius(p);
      ctx.moveTo(p.x + r, p.y);
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      if (!q) break;
      const length = Math.hypot(q.x - p.x, q.y - p.y);
      if (!length) continue;
      const nx = (q.y - p.y) / length, ny = (p.x - q.x) / length;
      const end = radius(q);
      ctx.moveTo(p.x + nx * r, p.y + ny * r);
      ctx.lineTo(q.x + nx * end, q.y + ny * end);
      ctx.lineTo(q.x - nx * end, q.y - ny * end);
      ctx.lineTo(p.x - nx * r, p.y - ny * r);
      ctx.closePath();
    }
    ctx.fill();
    ctx.restore();
    return;
  }

  // Одиночная точка (клик)
  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    ctx.beginPath();
    if (stroke.markerTip === 'flat') ctx.rect(p.x - stroke.baseWidth/2, p.y - stroke.baseWidth/2, stroke.baseWidth, stroke.baseWidth);
    else ctx.arc(p.x, p.y, stroke.baseWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (stroke.points.length === 2 || stroke.pathMode === 'polyline') {
    const [p0] = stroke.points;
    ctx.lineWidth = stroke.baseWidth;
    ctx.lineCap = stroke.markerTip === 'flat' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    for (let i = 1; i < stroke.points.length; i++) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  try {
    const { outline: outlinePoints, path } = getGeometry(stroke);

    if (path || outlinePoints.length >= 3) {
      if (path) {
        ctx.fill(path);
        ctx.restore();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(outlinePoints[0][0], outlinePoints[0][1]);
      for (let i = 1; i < outlinePoints.length; i++) {
        ctx.lineTo(outlinePoints[i][0], outlinePoints[i][1]);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      return;
    }
  } catch (err) {
    console.error('getStroke error:', err);
  }

  // Надежный fallback: плавная полилиния через квадратичные кривые
  ctx.lineWidth = stroke.baseWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(stroke.points[0].x, stroke.points[0].y);

  for (let i = 1; i < stroke.points.length - 1; i++) {
    const p0 = stroke.points[i];
    const p1 = stroke.points[i + 1];
    const midX = (p0.x + p1.x) / 2;
    const midY = (p0.y + p1.y) / 2;
    ctx.quadraticCurveTo(p0.x, p0.y, midX, midY);
  }

  const last = stroke.points[stroke.points.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();

  ctx.restore();
}

// One stroke operation per matching marker style prevents accumulated
// opacity on overlapping highlights without allocating another full canvas.
export function drawMarkers(ctx: CanvasRenderingContext2D, markers: Stroke[]) {
  const batches = new Map<string, Stroke[]>();
  for (const marker of markers) {
    if (!marker.markerTip || marker.points.length < 2) {
      drawStrokeToCanvas(ctx, marker);
      continue;
    }
    const key = [marker.color,marker.opacity,marker.baseWidth,marker.markerTip].join('/');
    const batch = batches.get(key);
    if (batch) batch.push(marker);
    else batches.set(key, [marker]);
  }
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.lineJoin = 'round';
  for (const batch of batches.values()) {
    const s = batch[0];
    ctx.strokeStyle = s.color;
    ctx.globalAlpha = s.opacity;
    ctx.lineWidth = s.baseWidth;
    ctx.lineCap = s.markerTip === 'flat' ? 'butt' : 'round';
    ctx.beginPath();
    for (const { points } of batch) {
      ctx.moveTo(points[0].x, points[0].y);
      for (let i=1; i<points.length; i++) ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.stroke();
  }
  ctx.restore();
}
