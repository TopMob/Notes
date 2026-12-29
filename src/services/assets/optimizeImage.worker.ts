// Only ordinary 8-bit PNGs without animation, private chunks or color profiles.
function simplePng(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer);
  if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
      bytes[24] !== 8 || ![2,6].includes(bytes[25]) || view.getUint32(16) * view.getUint32(20) > 6_000_000) return false;
  for (let i = 8; i + 12 <= bytes.length;) {
    const kind = String.fromCharCode(...bytes.subarray(i+4, i+8));
    i += 12 + view.getUint32(i);
    if (kind === 'IEND') return i === bytes.length;
    if (!['IHDR','IDAT','sRGB'].includes(kind)) return false;
  }
  return false;
}

async function optimize(file: Blob) {
  const png = file.type === 'image/png';
  if (png && !simplePng(new Uint8Array(await file.arrayBuffer()))) return file;
  const source = await createImageBitmap(file);
  const {width, height} = source;
  try {
    if (width * height > 16_000_000 || width > 8192 || height > 8192) return file;
    const canvas = new OffscreenCanvas(width,height);
    const ctx = canvas.getContext('2d',{willReadFrequently:png});
    if (!ctx) return file;
    ctx.drawImage(source,0,0);
    source.close();
    const result = await canvas.convertToBlob({type:'image/webp',quality:png ? 1 : 0.9});
    if (result.type !== 'image/webp' || result.size > file.size * 0.95) return file;
    const check = await createImageBitmap(result);
    try {
      if (check.width !== width || check.height !== height) return file;
      if (png) {
        const bytes = new Uint8Array(await result.arrayBuffer());
        const view = new DataView(bytes.buffer);
        let lossless = false;
        for (let i=12; i+8 <= bytes.length;) {
          const tag = String.fromCharCode(...bytes.subarray(i,i+4));
          if (tag === 'VP8L') { lossless = true; break; }
          const size = view.getUint32(i+4,true);
          i += 8 + size + size % 2;
        }
        if (!lossless) return file;
        const before = ctx.getImageData(0,0,width,height).data;
        ctx.clearRect(0,0,width,height);
        ctx.drawImage(check,0,0);
        const after = ctx.getImageData(0,0,width,height).data;
        for (let i=0; i<before.length; i++) {
          if (before[i] !== after[i] || (i % 4 === 3 && before[i] !== 255)) return file;
        }
      }
      return result;
    } finally { check.close(); }
  } finally { source.close(); }
}

self.onmessage = async (event: MessageEvent<Blob>) => {
  const file = event.data;
  self.postMessage(await optimize(file).catch(() => file));
};
export {};
