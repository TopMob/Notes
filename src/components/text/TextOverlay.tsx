import { useShallow } from 'zustand/react/shallow';
import React from 'react';
import { Viewport } from '../../canvas/engine/Viewport';
import { useUiStore } from '../../store/useUiStore';
import { TextBlock } from '../../types/textblock';
import { Camera, ViewportSize } from '../../types/canvas';
import { useCanvasStore } from '../../store/useCanvasStore';
import { TextBlockView } from './TextBlockView';

interface TextOverlayProps {
  camera: Camera;
  viewportSize: ViewportSize;
}

export const TextOverlay: React.FC<TextOverlayProps> = ({
  camera,
  viewportSize,
}) => {
  // Move one parent transform per frame. Only reconsider the list when
  // crossing a coarse viewport boundary, keeping a buffer on all sides.
  const bounds = Viewport.getVisibleWorldBounds(camera, viewportSize, 0.25);
  const step = 128;
  return (
    <div
      className="dom-text-overlay"
      style={{
        width: `${viewportSize.w}px`,
        height: `${viewportSize.h}px`,
      }}
      onClick={(e) => {
        // Если кликнули на свободную область оверлея
        if (e.target === e.currentTarget) {
          useCanvasStore.getState().clearSelection();
        }
      }}
    >
      <div style={{
        position: 'absolute', transformOrigin: '0 0',
        transform: `translate(${viewportSize.w / 2 - camera.x * camera.zoom}px, ${viewportSize.h / 2 - camera.y * camera.zoom}px) scale(${camera.zoom})`,
      }}>
        <TextBlocks
          left={Math.floor(bounds.minX / step) * step}
          right={Math.ceil(bounds.maxX / step) * step}
          top={Math.floor(bounds.minY / step) * step}
          bottom={Math.ceil(bounds.maxY / step) * step}
        />
      </div>
    </div>
  );
};

// Rich HTML can overflow horizontally (tables) or grow asynchronously (images
// and math). Cull only blocks whose text wraps inside the specified width.
const simpleBlocks = new WeakMap<TextBlock, boolean>();
function isSimple(block: TextBlock) {
  let simple = simpleBlocks.get(block);
  if (simple === undefined) {
    simple = !/<(?!\/?(?:p|div|br|b|strong|em|i|u|s|sup|sub)\s*\/?>)/i.test(block.contentHTML);
    simpleBlocks.set(block, simple);
  }
  return simple;
}

interface WindowBounds { left: number; top: number; right: number; bottom: number }

const TextBlocks = React.memo(function TextBlocks({ left, top, right, bottom }: WindowBounds) {
  const { textBlocks, selectedTextBlockIds, textBlockHeights } = useCanvasStore(useShallow(state => ({
    textBlocks: state.textBlocks,
    selectedTextBlockIds: state.selectedTextBlockIds,
    textBlockHeights: state.textBlockHeights,
  })));
  const exporting = useUiStore(state => state.renderingPage);
  const [focused, setFocused] = React.useState<string | undefined>();
  const observer = React.useMemo(() => typeof ResizeObserver !== 'undefined' ? new ResizeObserver(entries => {
    const heights = new Map<string, number>();
    for (const entry of entries) {
      const node = entry.target as HTMLElement;
      const id = node.dataset.textBlockId;
      if (id && node.isConnected) heights.set(id, Math.ceil(entry.borderBoxSize?.[0]?.blockSize ?? node.offsetHeight));
    }
    useCanvasStore.getState().setTextBlockHeights(heights);
  }) : null, []);
  const observeHeight = React.useCallback((node: HTMLDivElement, id: string) => {
    if (observer) observer.observe(node);
    else useCanvasStore.getState().setTextBlockHeight(id, node.offsetHeight);
    return () => observer?.unobserve(node);
  }, [observer]);

  const selected = new Set(selectedTextBlockIds);
  const visible = exporting || textBlocks.length < 50 ? textBlocks : textBlocks.filter(block => {
    if (selected.has(block.id) || focused === block.id || !isSimple(block)) return true;
    if (block.x > right || block.x + block.width < left || block.y > bottom) return false;
    // A block first encountered above the viewport can still extend into it.
    // Until measured, allow one line per character, even on very narrow notes.
    const height = textBlockHeights[block.id] || 64 + 32 * block.contentHTML.length;
    return block.y + height >= top;
  });

  return (
    <div
      onFocusCapture={event => setFocused(event.target.closest<HTMLElement>('[data-text-block-id]')?.dataset.textBlockId)}
      onBlurCapture={() => setFocused(undefined)}
    >
      {visible.map(block => (
        <TextBlockView key={block.id} block={block} isActive={selected.has(block.id)} observeHeight={observeHeight} />
      ))}
    </div>
  );
});
