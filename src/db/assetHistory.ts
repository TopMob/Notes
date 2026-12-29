import type { TextBlock } from '../types/textblock';

// Undo/redo is scoped to the current canvas. A hidden or deleted block in that
// history can still reference an image originally inserted on a different page.
const history = new Set<string>();

export function collectImageIds(blocks: TextBlock[], target: Set<string>) {
  for (const { contentHTML } of blocks) {
    if (!/data-asset-id/i.test(contentHTML)) continue;
    for (const match of contentHTML.matchAll(/\bdata-asset-id\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
      target.add(match[1] || match[2] || match[3]);
    }
  }
}

export function recordAssetHistory(blocks: TextBlock[]) {
  collectImageIds(blocks, history);
}

export function resetAssetHistory(blocks: TextBlock[]) {
  history.clear();
  recordAssetHistory(blocks);
}

export function inAssetHistory(id: string) {
  return history.has(id);
}
