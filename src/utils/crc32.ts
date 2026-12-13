const crcTable = Uint32Array.from({length:256}, (_,i) => {
  let crc=i; for(let bit=0;bit<8;bit++) crc=(crc&1)?0xedb88320^(crc>>>1):crc>>>1;
  return crc>>>0;
});
export async function crc32(blob: Blob): Promise<number> {
  let crc=0xffffffff;
  const reader=blob.stream().getReader();
  try {
    while (true) {
      const {done,value}=await reader.read(); if(done) break;
      for(const byte of value) crc=crcTable[(crc^byte)&255]^(crc>>>8);
    }
  } finally { reader.releaseLock(); }
  return (crc^0xffffffff)>>>0;
}
