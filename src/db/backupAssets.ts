import type { ImageAssetRecord } from './idb';
import { crc32 } from '../utils/crc32';

export type BackupAsset = Omit<ImageAssetRecord, 'blob'> & { base64: string; crc32: number };

export async function encodeAsset({ blob, ...metadata }: ImageAssetRecord): Promise<BackupAsset> {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',')[1]);
    reader.onerror = () => reject(new Error('Не удалось прочитать изображение для копии.'));
    reader.readAsDataURL(blob);
  });
  return { ...metadata, base64, crc32: await crc32(blob) };
}

// Finish all decoding and checks before opening the replacement transaction.
export async function decodeAssets(rows: unknown, requiredIds: string[]): Promise<ImageAssetRecord[]> {
  const invalid = () => new Error('В копии отсутствует или повреждено изображение. Заметки не изменены.');
  if (!Array.isArray(rows) || rows.length !== requiredIds.length) throw invalid();
  const remaining = new Set(requiredIds);
  const assets: ImageAssetRecord[] = [];
  for (const row of rows) {
    if (!row || !remaining.delete(row.id) || typeof row.base64 !== 'string' || !row.base64 ||
        typeof row.mimeType !== 'string' || !Number.isFinite(row.createdAt) ||
        (row.pageId !== undefined && typeof row.pageId !== 'string') ||
        (row.name !== undefined && typeof row.name !== 'string') ||
        [row.width, row.height].some(n => n !== undefined && (!Number.isFinite(n) || n < 0))) throw invalid();
    let binary: string;
    try { binary = atob(row.base64); } catch { throw invalid(); }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    const { id, pageId, mimeType, name, width, height, createdAt } = row;
    const blob = new Blob([bytes], { type: mimeType });
    if (!blob.size || await crc32(blob) !== row.crc32) throw invalid();
    assets.push({ id, pageId, blob, mimeType, name, width, height, createdAt });
  }
  return assets;
}
