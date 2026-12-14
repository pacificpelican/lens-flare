import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { SqliteDatabase } from '../dist/backend/db/database.js';
import { initializeSchema } from '../dist/backend/db/schema.js';
import { PhotoService } from '../dist/backend/services/photo.service.js';
import { ExifService } from '../dist/backend/services/exif.service.js';
import { PhotoController } from '../dist/backend/controllers/photo.controller.js';

const response = () => ({
  statusCode: 0, body: undefined, headers: {},
  status(code) { this.statusCode = code; return this; },
  json(value) { this.body = value; return this; },
  setHeader(name, value) { this.headers[name] = value; },
  send(value) { this.body = value; return this; },
});
const exists = (file) => access(file).then(() => true, () => false);

test('camera uploads appear in fresh gallery results while AI descriptions are pending', { timeout: 5000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'lens-flare-camera-test-'));
  const db = new SqliteDatabase(':memory:');
  await db.init();
  let releaseDescription;
  const pendingDescription = new Promise((resolve) => { releaseDescription = resolve; });
  let finishDescriptions;
  const descriptionsFinished = new Promise((resolve) => { finishDescriptions = resolve; });
  let finished = 0;
  try {
    await initializeSchema(db);
    await db.run('INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['user', 'test@example.com', 'hash', '2026', '2026']);
    const photos = new PhotoService(db);
    const setUploadDescription = photos.setUploadDescription.bind(photos);
    photos.setUploadDescription = async (...args) => {
      try {
        await setUploadDescription(...args);
      } finally {
        if (++finished === 2) finishDescriptions();
      }
    };
    const controller = new PhotoController(photos, new ExifService(), {
      isEnabled: () => true,
      generateDescription: () => pendingDescription,
    }, directory);
    const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#808080' } }).jpeg().toBuffer();
    const user = { user_id: 'user' };
    const capture = async (index) => {
      const filename = `camera-${index}.jpg`;
      await writeFile(path.join(directory, filename), image);
      const result = response();
      await controller.upload({
        user,
        body: { title: `Photo ${index}` },
        files: [{ filename, originalname: filename, mimetype: 'image/jpeg', size: image.length }],
      }, result);
      assert.equal(result.statusCode, 201);
      return result.body.data;
    };

    const first = await capture(1);
    const second = await capture(2);
    const gallery = response();
    await controller.list({ user, query: {} }, gallery);
    assert.equal(gallery.statusCode, 200);
    assert.equal(gallery.headers['Cache-Control'], 'no-store');
    assert.deepEqual(new Set(gallery.body.data.map((photo) => photo.id)), new Set([first.id, second.id]));
    assert.ok(gallery.body.data.every((photo) => photo.ai_description === null));

    await photos.updatePhoto(second.id, user.user_id, { aiDescription: 'Newer description' });
    releaseDescription('AI description');
    await descriptionsFinished;
    assert.equal((await photos.getPhoto(first.id, user.user_id)).ai_description, 'AI description');
    assert.equal((await photos.getPhoto(second.id, user.user_id)).ai_description, 'Newer description');
  } finally {
    releaseDescription(null);
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('migrates existing photo tables without the version columns', async () => {
  const db = new SqliteDatabase(':memory:');
  await db.init();
  try {
    await db.run('CREATE TABLE photos (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, filename TEXT NOT NULL, original_filename TEXT NOT NULL, title TEXT NOT NULL, user_description TEXT, ai_description TEXT, exif_data TEXT, file_size INTEGER NOT NULL, mime_type TEXT NOT NULL, upload_date TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)');
    await initializeSchema(db);
    await initializeSchema(db);
    const columns = (await db.query('PRAGMA table_info(photos)')).map((column) => column.name);
    assert.ok(columns.includes('display_filename'));
    assert.ok(columns.includes('edited_filename'));
  } finally {
    await db.close();
  }
});

test('edits are stored beside the preserved original and can be reverted', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'lens-flare-versions-test-'));
  const db = new SqliteDatabase(':memory:');
  await db.init();
  try {
    await initializeSchema(db);
    await db.run('INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', ['user', 'test@example.com', 'hash', '2026', '2026']);
    const original = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#336699' } })
      .withMetadata({ orientation: 6, exif: { IFD0: { Make: 'TestCam', Model: 'Model 1' } } })
      .jpeg().toBuffer();
    await writeFile(path.join(directory, 'original.jpg'), original);
    const photos = new PhotoService(db);
    const photo = await photos.createPhoto({ userId: 'user', filename: 'original.jpg', originalFilename: 'IMG_1.jpg', title: 'Photo', mimeType: 'image/jpeg', fileSize: original.length });
    const controller = new PhotoController(photos, new ExifService(), {}, directory);
    const replace = async (filename, width) => {
      await writeFile(path.join(directory, filename), await sharp({ create: { width, height: 10, channels: 3, background: '#999999' } }).jpeg().toBuffer());
      const result = response();
      await controller.replacePhoto({ user: { user_id: 'user' }, params: { id: photo.id }, file: { filename } }, result);
      assert.equal(result.statusCode, 200);
      return result.body.data;
    };

    const firstEdit = await replace('edit-1.jpg', 30);
    assert.equal(firstEdit.filename, 'original.jpg');
    assert.equal(firstEdit.edited_filename, 'edit-1.jpg');
    assert.deepEqual(await readFile(path.join(directory, 'original.jpg')), original);
    const editedExif = await new ExifService().extractExif(path.join(directory, 'edit-1.jpg'));
    assert.equal(editedExif.make, 'TestCam');
    assert.equal(editedExif.orientation, 1);

    await replace('edit-2.jpg', 25);
    assert.equal(await exists(path.join(directory, 'edit-1.jpg')), false);

    const exported = response();
    await controller.export({ user: { user_id: 'user' }, params: { id: photo.id }, body: { format: 'png' } }, exported);
    assert.equal((await sharp(exported.body).metadata()).width, 25);

    const reverted = response();
    await controller.revert({ user: { user_id: 'user' }, params: { id: photo.id } }, reverted);
    assert.equal(reverted.statusCode, 200);
    assert.equal(reverted.body.data.edited_filename, null);
    assert.equal(await exists(path.join(directory, 'edit-2.jpg')), false);

    await replace('edit-3.jpg', 20);
    const deleted = response();
    await controller.delete({ user: { user_id: 'user' }, params: { id: photo.id } }, deleted);
    assert.equal(deleted.statusCode, 200);
    assert.equal(await exists(path.join(directory, 'original.jpg')), false);
    assert.equal(await exists(path.join(directory, 'edit-3.jpg')), false);
  } finally {
    await db.close();
    await rm(directory, { recursive: true, force: true });
  }
});
