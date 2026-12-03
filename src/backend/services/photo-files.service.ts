import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';
import { decodeHeifToPng, isHeif, readHeifMetadata } from './heif.service.js';

const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');
const MAX_APP1_PAYLOAD = 0xffff - 2;

/** Mime types that browsers cannot display directly, so a JPEG rendition is stored alongside. */
export function needsDisplayRendition(mimeType: string): boolean {
  return /^image\/hei[cf]/i.test(mimeType);
}

/**
 * Writes `<name>-display.jpg` next to a HEIF original and returns its filename.
 * Decoded pixels are already upright and are converted from the embedded profile to sRGB.
 */
export async function createDisplayRendition(uploadDir: string, filename: string): Promise<string> {
  const displayFilename = `${path.basename(filename, path.extname(filename))}-display.jpg`;
  const png = await decodeHeifToPng(await fs.readFile(path.join(uploadDir, filename)));
  await sharp(png).jpeg({ quality: 90 }).toFile(path.join(uploadDir, displayFilename));
  return displayFilename;
}

/** Image bytes that sharp can process, decoding HEIF (which sharp cannot) to PNG. */
export async function readProcessableImage(filePath: string): Promise<Buffer> {
  const buffer = await fs.readFile(filePath);
  return isHeif(buffer) ? decodeHeifToPng(buffer) : buffer;
}

/** The EXIF block of an image, prefixed with "Exif\0\0" as in a JPEG APP1 segment. */
export async function readExifBlock(buffer: Buffer): Promise<Buffer | undefined> {
  const exif = isHeif(buffer) ? readHeifMetadata(buffer).exif : (await sharp(buffer).metadata()).exif;
  if (!exif?.length) return undefined;
  if (exif.subarray(0, 6).equals(EXIF_HEADER)) return exif;
  const marker = exif.toString('latin1', 0, 2);
  return marker === 'II' || marker === 'MM' ? Buffer.concat([EXIF_HEADER, exif]) : undefined;
}

/**
 * Adapts an original's EXIF block to an edited, already-upright image: Orientation is reset
 * to 1, the stale thumbnail IFD is dropped and the pixel dimensions are updated.
 */
export function normalizeExifForEdit(exifBlock: Buffer, width: number, height: number): Buffer {
  const exif = Buffer.from(exifBlock);
  const tiff = EXIF_HEADER.length;
  const little = exif.toString('latin1', tiff, tiff + 2) === 'II';
  const u16 = (pos: number) => (little ? exif.readUInt16LE(pos) : exif.readUInt16BE(pos));
  const u32 = (pos: number) => (little ? exif.readUInt32LE(pos) : exif.readUInt32BE(pos));
  const w16 = (value: number, pos: number) => (little ? exif.writeUInt16LE(value, pos) : exif.writeUInt16BE(value, pos));
  const w32 = (value: number, pos: number) => (little ? exif.writeUInt32LE(value, pos) : exif.writeUInt32BE(value, pos));

  const visitIfd = (offset: number, visit: (tag: number, type: number, entry: number) => void): number => {
    const ifd = tiff + offset;
    const count = u16(ifd);
    if (ifd + 2 + count * 12 + 4 > exif.length) throw new Error('Truncated EXIF IFD');
    for (let index = 0; index < count; index++) {
      const entry = ifd + 2 + index * 12;
      visit(u16(entry), u16(entry + 2), entry);
    }
    return ifd + 2 + count * 12;
  };

  let exifIfdOffset: number | undefined;
  const nextIfdPointer = visitIfd(u32(tiff + 4), (tag, type, entry) => {
    if (tag === 0x0112 && type === 3) w16(1, entry + 8);
    if (tag === 0x8769) exifIfdOffset = u32(entry + 8);
  });
  w32(0, nextIfdPointer);

  if (exifIfdOffset) {
    visitIfd(exifIfdOffset, (tag, type, entry) => {
      const value = tag === 0xa002 ? width : tag === 0xa003 ? height : undefined;
      if (value === undefined) return;
      if (type === 3 && value <= 0xffff) w16(value, entry + 8);
      else if (type === 4) w32(value, entry + 8);
    });
  }
  return exif;
}

/** Inserts an EXIF APP1 segment into a JPEG, replacing any existing one. */
export function insertJpegExif(jpeg: Buffer, exifBlock: Buffer): Buffer {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('Not a JPEG');
  if (exifBlock.length > MAX_APP1_PAYLOAD) throw new Error('EXIF block too large for a JPEG segment');

  const kept: Buffer[] = [];
  let insertAt = 0;
  let pos = 2;
  while (pos + 4 <= jpeg.length && jpeg[pos] === 0xff) {
    const marker = jpeg[pos + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const end = pos + 2 + jpeg.readUInt16BE(pos + 2);
    const segment = jpeg.subarray(pos, end);
    const isExif = marker === 0xe1 && segment.subarray(4, 10).equals(EXIF_HEADER);
    if (!isExif) kept.push(segment);
    if (marker === 0xe0 && pos === 2) insertAt = kept.length;
    pos = end;
  }
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(exifBlock.length + 2, 2);
  kept.splice(insertAt, 0, app1, exifBlock);
  return Buffer.concat([jpeg.subarray(0, 2), ...kept, jpeg.subarray(pos)]);
}

/** Copies the original's EXIF into an edited JPEG. Returns the input unchanged when not possible. */
export async function copyExifToEditedJpeg(originalPath: string, editedJpeg: Buffer): Promise<Buffer> {
  try {
    const exif = await readExifBlock(await fs.readFile(originalPath));
    if (!exif) return editedJpeg;
    const { width, height } = await sharp(editedJpeg).metadata();
    if (!width || !height) return editedJpeg;
    return insertJpegExif(editedJpeg, normalizeExifForEdit(exif, width, height));
  } catch (error) {
    console.warn('Could not copy EXIF to edited photo:', error instanceof Error ? error.message : 'unknown error');
    return editedJpeg;
  }
}
