import decodeHeic from 'heic-decode';
import sharp from 'sharp';
import zlib from 'zlib';

// Minimal ISO-BMFF (HEIF) reader. Sharp's bundled libheif cannot read current iPhone
// files, so EXIF and ICC are located here and pixels are decoded by heic-decode (WASM).

interface Box {
  type: string;
  body: number;
  end: number;
}

const HEIF_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

function readBoxes(buf: Buffer, start: number, end: number): Box[] {
  const boxes: Box[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = buf.readUInt32BE(pos);
    let header = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = Number(buf.readBigUInt64BE(pos + 8));
      header = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < header || pos + size > end) break;
    boxes.push({ type: buf.toString('latin1', pos + 4, pos + 8), body: pos + header, end: pos + size });
    pos += size;
  }
  return boxes;
}

function readUInt(buf: Buffer, pos: number, size: number): number {
  if (size === 0) return 0;
  if (size === 2) return buf.readUInt16BE(pos);
  if (size === 4) return buf.readUInt32BE(pos);
  if (size === 8) return Number(buf.readBigUInt64BE(pos));
  throw new Error(`Unsupported HEIF field size: ${size}`);
}

function getBrands(buf: Buffer): string[] {
  if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return [];
  const size = Math.min(buf.readUInt32BE(0), buf.length);
  const brands = [buf.toString('latin1', 8, 12)];
  for (let pos = 16; pos + 4 <= size; pos += 4) brands.push(buf.toString('latin1', pos, pos + 4));
  return brands;
}

/** True for HEIC/HEIF stills (not AVIF, which shares the container format). */
export function isHeif(buf: Buffer): boolean {
  const brands = getBrands(buf);
  if (!brands.length || AVIF_BRANDS.has(brands[0])) return false;
  if (brands[0] === 'mif1' || brands[0] === 'msf1') {
    return !brands.some((brand) => AVIF_BRANDS.has(brand)) || brands.some((brand) => brand.startsWith('he'));
  }
  return HEIF_BRANDS.has(brands[0]);
}

export interface HeifMetadata {
  /** EXIF block prefixed with "Exif\0\0", as stored in a JPEG APP1 segment. */
  exif?: Buffer;
  icc?: Buffer;
}

export function readHeifMetadata(buf: Buffer): HeifMetadata {
  const meta = readBoxes(buf, 0, buf.length).find((box) => box.type === 'meta');
  if (!meta) return {};
  const children = readBoxes(buf, meta.body + 4, meta.end);
  const child = (type: string) => children.find((box) => box.type === type);

  const pitm = child('pitm');
  const primaryId = pitm ? (buf[pitm.body] === 0 ? buf.readUInt16BE(pitm.body + 4) : buf.readUInt32BE(pitm.body + 4)) : undefined;

  const itemTypes = new Map<number, string>();
  const iinf = child('iinf');
  if (iinf) {
    const countSize = buf[iinf.body] === 0 ? 2 : 4;
    for (const infe of readBoxes(buf, iinf.body + 4 + countSize, iinf.end)) {
      const version = buf[infe.body];
      if (infe.type !== 'infe' || version < 2) continue;
      const idSize = version === 2 ? 2 : 4;
      const id = readUInt(buf, infe.body + 4, idSize);
      itemTypes.set(id, buf.toString('latin1', infe.body + 4 + idSize + 2, infe.body + 4 + idSize + 6));
    }
  }

  const result: HeifMetadata = {};
  const exifId = [...itemTypes].find(([, type]) => type === 'Exif')?.[0];
  const iloc = child('iloc');
  if (exifId !== undefined && iloc) {
    const data = readItemData(buf, iloc, child('idat'), exifId);
    if (data && data.length > 4) {
      const tiffStart = 4 + data.readUInt32BE(0);
      const tiff = data.subarray(tiffStart);
      const marker = tiff.toString('latin1', 0, 2);
      if (marker === 'MM' || marker === 'II') result.exif = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
    }
  }

  const iprp = child('iprp');
  if (iprp && primaryId !== undefined) {
    const iprpChildren = readBoxes(buf, iprp.body, iprp.end);
    const ipco = iprpChildren.find((box) => box.type === 'ipco');
    const properties = ipco ? readBoxes(buf, ipco.body, ipco.end) : [];
    for (const index of iprpChildren.filter((box) => box.type === 'ipma').flatMap((ipma) => readAssociations(buf, ipma, primaryId))) {
      const property = properties[index - 1];
      if (property?.type !== 'colr') continue;
      const colourType = buf.toString('latin1', property.body, property.body + 4);
      if (colourType === 'prof' || colourType === 'rICC') {
        result.icc = Buffer.from(buf.subarray(property.body + 4, property.end));
        break;
      }
    }
  }

  return result;
}

function readItemData(buf: Buffer, iloc: Box, idat: Box | undefined, itemId: number): Buffer | undefined {
  const version = buf[iloc.body];
  let pos = iloc.body + 4;
  const offsetSize = buf[pos] >> 4;
  const lengthSize = buf[pos] & 0xf;
  const baseOffsetSize = buf[pos + 1] >> 4;
  const indexSize = version === 1 || version === 2 ? buf[pos + 1] & 0xf : 0;
  pos += 2;
  const itemCount = version < 2 ? buf.readUInt16BE(pos) : buf.readUInt32BE(pos);
  pos += version < 2 ? 2 : 4;

  for (let item = 0; item < itemCount; item++) {
    const id = version < 2 ? buf.readUInt16BE(pos) : buf.readUInt32BE(pos);
    pos += version < 2 ? 2 : 4;
    let constructionMethod = 0;
    if (version === 1 || version === 2) {
      constructionMethod = buf.readUInt16BE(pos) & 0xf;
      pos += 2;
    }
    pos += 2; // data_reference_index
    const baseOffset = readUInt(buf, pos, baseOffsetSize);
    pos += baseOffsetSize;
    const extentCount = buf.readUInt16BE(pos);
    pos += 2;
    const extents: Buffer[] = [];
    for (let extent = 0; extent < extentCount; extent++) {
      pos += indexSize;
      const offset = readUInt(buf, pos, offsetSize);
      pos += offsetSize;
      const length = readUInt(buf, pos, lengthSize);
      pos += lengthSize;
      const origin = constructionMethod === 1 && idat ? idat.body : 0;
      const start = origin + baseOffset + offset;
      const end = length === 0 ? (constructionMethod === 1 && idat ? idat.end : buf.length) : start + length;
      if (constructionMethod <= 1 && start <= end && end <= buf.length) extents.push(buf.subarray(start, end));
    }
    if (id === itemId) return extents.length ? Buffer.concat(extents) : undefined;
  }
  return undefined;
}

function readAssociations(buf: Buffer, ipma: Box, itemId: number): number[] {
  const version = buf[ipma.body];
  const wideIndex = (buf.readUInt32BE(ipma.body) & 1) === 1;
  let pos = ipma.body + 4;
  const entryCount = buf.readUInt32BE(pos);
  pos += 4;
  for (let entry = 0; entry < entryCount && pos < ipma.end; entry++) {
    const id = version < 1 ? buf.readUInt16BE(pos) : buf.readUInt32BE(pos);
    pos += version < 1 ? 2 : 4;
    const count = buf[pos++];
    const indices: number[] = [];
    for (let association = 0; association < count; association++) {
      indices.push(wideIndex ? buf.readUInt16BE(pos) & 0x7fff : buf[pos] & 0x7f);
      pos += wideIndex ? 2 : 1;
    }
    if (id === itemId) return indices;
  }
  return [];
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function insertPngIccProfile(png: Buffer, icc: Buffer): Buffer {
  const data = Buffer.concat([Buffer.from('icc\0\0', 'latin1'), zlib.deflateSync(icc)]);
  const typeAndData = Buffer.concat([Buffer.from('iCCP', 'latin1'), data]);
  const chunk = Buffer.alloc(typeAndData.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  typeAndData.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(typeAndData), chunk.length - 4);
  const ihdrEnd = 8 + 8 + png.readUInt32BE(8) + 4;
  return Buffer.concat([png.subarray(0, ihdrEnd), chunk, png.subarray(ihdrEnd)]);
}

/**
 * Decode the primary HEIF image to a lossless PNG. The decoder applies the HEIF
 * rotation/mirroring, so the pixels are upright; the source colour profile is embedded.
 */
export async function decodeHeifToPng(buf: Buffer): Promise<Buffer> {
  const { width, height, data } = await decodeHeic({ buffer: buf });
  const png = await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { raw: { width, height, channels: 4 } })
    .removeAlpha()
    .png({ compressionLevel: 1 })
    .toBuffer();
  const { icc } = readHeifMetadata(buf);
  return icc ? insertPngIccProfile(png, icc) : png;
}
