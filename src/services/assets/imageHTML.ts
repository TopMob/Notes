import { escapeHtml } from '../../utils/html';

export function imageHTML(asset: { id: string; width: number; height: number }, name: string) {
  const { id, width, height } = asset;
  const size = width && height ? ` width="${width}" height="${height}"` : '';
  return `<div class="image-wrapper"><img${size} data-asset-id="${escapeHtml(id)}" alt="${escapeHtml(name || 'Изображение')}" style="max-width: 100%; height: auto; border-radius: 6px; display: block; margin: 6px 0;" /></div><p><br></p>`;
}
