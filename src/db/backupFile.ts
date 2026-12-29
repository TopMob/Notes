import type { ImageAssetRecord } from './idb';
import type { FullDatabaseBackup } from './storage';
import { crc32 } from '../utils/crc32';

type Tables = Omit<FullDatabaseBackup['data'], 'assets'>;
const maxInflatedBytes = 256 * 1024 * 1024;
export const supportsGzip = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

async function* jsonParts(tables: Tables, assets: ImageAssetRecord[]) {
  yield `{"version":2,"exportedAt":${Date.now()},"data":{`;
  for (const [name, rows] of Object.entries(tables)) {
    yield JSON.stringify(name) + ':[';
    let chunk = '';
    for (let i=0; i<rows.length; i++) {
      chunk += (i ? ',' : '') + JSON.stringify(rows[i]);
      if (chunk.length >= 65536) {
        yield chunk;
        chunk = '';
      }
    }
    yield chunk + '],';
  }
  yield '"assets":[';
  for (const [i, {blob, ...metadata}] of assets.entries()) {
    const header = JSON.stringify({ ...metadata, crc32:await crc32(blob) });
    yield (i ? ',' : '') + header.slice(0,-1) + ',"base64":"';
    // Multiples of three keep padding confined to the final base64 fragment.
    const step = 192 * 1024;
    for (let start=0; start<blob.size; start+=step) {
      const part = blob.slice(start,start+step);
      yield await new Promise<string>((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Не удалось прочитать изображение для копии.'));
        reader.readAsDataURL(part);
      });
    }
    yield '"}';
  }
  yield ']}}';
}

function limitSize(message: string) {
  let total = 0;
  return new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      total += chunk.byteLength;
      if (total > maxInflatedBytes) throw new Error(message);
      controller.enqueue(chunk);
    },
  });
}

export async function makeBackupFile(tables: Tables, assets: ImageAssetRecord[], gzip: boolean) {
  const parts = jsonParts(tables, assets);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      const next = await parts.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
    async cancel() { await parts.return(undefined); },
  });
  const body = gzip ? stream
    .pipeThrough(limitSize('Объём данных превышает 256 МиБ. Сохраните обычную копию JSON.'))
    .pipeThrough(new CompressionStream('gzip')) : stream;
  return new Response(body, {headers:{'Content-Type':gzip ? 'application/gzip' : 'application/json'}}).blob();
}

export async function readBackupFile(file: File) {
  const header = new Uint8Array(await file.slice(0,2).arrayBuffer());
  if (header[0] !== 31 || header[1] !== 139) return file.text();
  if (!supportsGzip) throw new Error('Распакуйте файл GZIP и выберите JSON.');
  const message = 'После распаковки копия превышает 256 МиБ. Распакуйте файл отдельно и выберите JSON.';
  try {
    const body = file.stream().pipeThrough(new DecompressionStream('gzip'))
      .pipeThrough(limitSize(message));
    return await new Response(body).text();
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === message;
    throw new Error(tooLarge ? message : 'Не удалось распаковать копию. Проверьте файл GZIP.');
  }
}
