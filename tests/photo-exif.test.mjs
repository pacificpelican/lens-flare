import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SqliteDatabase } from '../dist/backend/db/database.js';
import { initializeSchema } from '../dist/backend/db/schema.js';
import { PhotoService } from '../dist/backend/services/photo.service.js';
import { ExifService } from '../dist/backend/services/exif.service.js';
import { PhotoController } from '../dist/backend/controllers/photo.controller.js';

function jpegWithInvalidInteropPointer(littleEndian = false) {
  const tiff = Buffer.alloc(512);
  const u16 = (value, offset) => littleEndian ? tiff.writeUInt16LE(value, offset) : tiff.writeUInt16BE(value, offset);
  const u32 = (value, offset) => littleEndian ? tiff.writeUInt32LE(value, offset) : tiff.writeUInt32BE(value, offset);
  tiff.write(littleEndian ? 'II' : 'MM');
  u16(42, 2);
  u32(8, 4);
  let dataOffset = 256;
  const ascii = (value) => {
    const bytes = Buffer.from(`${value}\0`);
    const offset = dataOffset;
    bytes.copy(tiff, offset);
    dataOffset += bytes.length;
    return [2, bytes.length, offset];
  };
  const rational = (numerator, denominator) => {
    const offset = dataOffset;
    u32(numerator, offset);
    u32(denominator, offset + 4);
    dataOffset += 8;
    return [5, 1, offset];
  };
  const ifd = (offset, entries) => {
    u16(entries.length, offset);
    entries.forEach(([tag, format, count, value], index) => {
      const entry = offset + 2 + index * 12;
      u16(tag, entry);
      u16(format, entry + 2);
      u32(count, entry + 4);
      if (format === 3 && count === 1) u16(value, entry + 8);
      else u32(value, entry + 8);
    });
  };
  ifd(8, [
    [0x010f, ...ascii('Rewindpix')],
    [0x0110, ...ascii('PS135')],
    [0x0132, ...ascii('2026:10:26 17:28:12')],
    [0x8769, 4, 1, 64],
  ]);
  ifd(64, [
    [0x829a, ...rational(1, 60)],
    [0x829d, ...rational(22, 10)],
    [0x8827, 3, 1, 1219],
    [0x9003, ...ascii('2026:10:26 17:28:12')],
    [0x9004, ...ascii('2026:10:26 17:28:12')],
    [0x9209, 3, 1, 0],
    [0x920a, ...rational(35, 1)],
    // Like the camera file, this points into text instead of an interoperability IFD.
    [0xa005, 4, 1, 256],
  ]);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0'), tiff.subarray(0, dataOffset)]);
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(app1.length + 2, 4);
  return Buffer.concat([header, app1, Buffer.from([0xff, 0xd9])]);
}

for (const littleEndian of [false, true]) {
  test(`recovers camera settings and raw dates despite an invalid optional IFD (${littleEndian ? 'II' : 'MM'})`, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'lens-flare-exif-test-'));
    try {
      const filename = path.join(directory, 'malformed-interop.jpg');
      await writeFile(filename, jpegWithInvalidInteropPointer(littleEndian));
      const service = new ExifService();
      const exif = await service.extractExif(filename);
      assert.ok(exif);
      const formatted = service.formatExifForDisplay(exif);
      assert.equal(formatted['Camera Make'], 'Rewindpix');
      assert.equal(formatted['Camera Model'], 'PS135');
      assert.equal(formatted['Date Taken'], '2026-10-26 17:28:12 (camera time; timezone not shown)');
      assert.equal(formatted['Date Digitized'], formatted['Date Taken']);
      assert.equal(formatted['Date Modified'], formatted['Date Taken']);
      assert.equal(formatted['ISO'], '1219');
      assert.equal(formatted['Shutter Speed'], '1/60');
      assert.equal(formatted['Aperture'], 'f/2.2');
      assert.equal(formatted['Focal Length'], '35mm');
      assert.equal(formatted['Flash'], 'Did not fire');

      await writeFile(filename, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      assert.equal(await service.extractExif(filename), null);
      await writeFile(filename, Buffer.from('not a JPEG'));
      assert.equal(await service.extractExif(filename), null);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('capture time uses the original EXIF date without guessing a timezone', async () => {
  const service = new ExifService();
  const exif = await service.extractExif(path.resolve('node_modules/exif-parser/test/starfish.jpg'));
  assert.equal(exif.dateTime, '2013:05:10 15:21:35');
  assert.equal(exif.dateDigitized, '2013:05:10 15:21:35');
  const formatted = service.formatExifForDisplay(exif);
  assert.equal(formatted['Date Taken'], '2013-05-10 15:21:35 (camera time; timezone not shown)');
  assert.equal(formatted['Camera Make'], 'Nokia');
  assert.equal(formatted['Camera Model'], 'Lumia 820');
  const otherDates = service.formatExifForDisplay({ dateDigitized: '2021:02:03 04:05:06', dateModified: '2022:03:04 05:06:07' });
  assert.equal(otherDates['Date Taken'], undefined);
  assert.match(otherDates['Date Digitized'], /^2021-02-03 04:05:06/);
  assert.match(otherDates['Date Modified'], /^2022-03-04 05:06:07/);
  assert.equal(service.formatExifForDisplay({ dateTime: '2021-02-03T04:05:06+02:00' })['Date Taken'], '2021-02-03T04:05:06+02:00');
});

test('photo responses normalize stored EXIF and recover dates for existing files', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'lens-flare-exif-test-'));
  const db = new SqliteDatabase(':memory:');
  await db.init();
  try {
    await initializeSchema(db);
    await db.run('INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['user', 'test@example.com', 'hash', '2026', '2026']);
    await copyFile(path.resolve('node_modules/exif-parser/test/starfish.jpg'), path.join(directory, 'old-photo.jpg'));
    const photos = new PhotoService(db);
    const photo = await photos.createPhoto({ userId: 'user', filename: 'old-photo.jpg', originalFilename: 'old-photo.jpg', title: 'Old photo', mimeType: 'image/jpeg', fileSize: 1, exifData: { 'Camera Make': 'Nokia', 'Date Taken': '1368199295' } });
    assert.deepEqual(photo.exif_data, { 'Camera Make': 'Nokia', 'Date Taken': '1368199295' });
    const listed = await photos.listPhotos('user');
    assert.deepEqual(listed.photos[0].exif_data, photo.exif_data);

    const controller = new PhotoController(photos, new ExifService(), {}, directory);
    const result = { statusCode: 0, body: undefined, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await controller.getDetail({ user: { user_id: 'user' }, params: { id: photo.id } }, result);
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.data.exif_data['Date Taken'], '2013-05-10 15:21:35 (camera time; timezone not shown)');
    assert.equal(result.body.data.exif_data['Camera Model'], 'Lumia 820');

    await db.run('UPDATE photos SET exif_data = ? WHERE id = ?', ['not json', photo.id]);
    assert.equal((await photos.getPhoto(photo.id, 'user')).exif_data, null);
    await db.run('UPDATE photos SET exif_data = ? WHERE id = ?', ['["not metadata"]', photo.id]);
    assert.equal((await photos.getPhoto(photo.id, 'user')).exif_data, null);
    await db.run('UPDATE photos SET exif_data = ? WHERE id = ?', [null, photo.id]);
    assert.equal((await photos.getPhoto(photo.id, 'user')).exif_data, null);
    await writeFile(path.join(directory, 'old-photo.jpg'), jpegWithInvalidInteropPointer());
    await controller.getDetail({ user: { user_id: 'user' }, params: { id: photo.id } }, result);
    assert.equal(result.statusCode, 200);
    assert.equal(result.body.data.exif_data['Camera Make'], 'Rewindpix');
    assert.equal(result.body.data.exif_data['ISO'], '1219');
    assert.equal(result.body.data.exif_data['Date Taken'], '2026-10-26 17:28:12 (camera time; timezone not shown)');
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});