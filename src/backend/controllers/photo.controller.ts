import { Request, Response } from 'express';
import { PhotoService } from '../services/photo.service.js';
import { ExifService } from '../services/exif.service.js';
import { AiDescriptionService } from '../services/ai-description.service.js';
import { ImageGenerationError, ImageGenerationService } from '../services/ai-image.service.js';
import { PaginatedResponse, Photo, PhotoDetail } from '@shared/types';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { createPhotoPdf } from '../services/photo-pdf.service.js';
import { addWatermark } from '../services/watermark.service.js';
import { MAX_WATERMARK_LENGTH, MAX_EXPORT_DIMENSION } from '../../shared/export-options.js';
import { MAX_GENERATION_PROMPT_LENGTH } from '../../shared/image-generation.js';
import { getPhotoContentFilename, getPhotoStoredFilenames } from '../../shared/photo-files.js';
import { isHeif } from '../services/heif.service.js';
import {
  copyExifToEditedJpeg,
  createDisplayRendition,
  needsDisplayRendition,
  readProcessableImage,
} from '../services/photo-files.service.js';

const SAFE_FILENAME = /^[a-z0-9\-_.]+$/i;

async function readFileStart(filePath: string, length = 64): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r');
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function getFilters(req: Request) {
  const tags = req.query.tags;
  return {
    search: req.query.search as string | undefined,
    tags: tags ? (Array.isArray(tags) ? tags.map(String) : [String(tags)]) : undefined,
    startDate: req.query.startDate as string | undefined,
    endDate: req.query.endDate as string | undefined,
    cameraModel: req.query.cameraModel as string | undefined,
    iso: req.query.iso ? parseInt(req.query.iso as string) : undefined,
  };
}

export class PhotoController {
  constructor(
    private photoService: PhotoService,
    private exifService: ExifService,
    private aiDescriptionService: AiDescriptionService,
    private uploadDir: string,
    private imageGenerationService?: ImageGenerationService
  ) {}

  private async getPhotoWithExif(photoId: string, userId: string): Promise<PhotoDetail> {
    const photo = await this.ensureDisplayFile(await this.photoService.getPhotoDetail(photoId, userId));
    if (path.basename(photo.filename) !== photo.filename) return photo;
    const exif = await this.exifService.extractExif(path.join(this.uploadDir, photo.filename));
    if (exif) {
      photo.exif_data = { ...photo.exif_data, ...this.exifService.formatExifForDisplay(exif) };
    }
    return photo;
  }

  /** Creates the missing viewable rendition for HEIC photos uploaded before renditions existed. */
  private async ensureDisplayFile<T extends Photo>(photo: T): Promise<T> {
    if (photo.display_filename || !needsDisplayRendition(photo.mime_type) || !SAFE_FILENAME.test(photo.filename)) return photo;
    try {
      const displayFilename = await createDisplayRendition(this.uploadDir, photo.filename);
      await this.photoService.setDisplayFile(photo.id, photo.user_id, displayFilename);
      return { ...photo, display_filename: displayFilename };
    } catch (error) {
      console.warn(`Could not create display image for ${photo.filename}:`, error instanceof Error ? error.message : 'unknown error');
      return photo;
    }
  }

  private async removeFiles(filenames: Array<string | null | undefined>): Promise<void> {
    for (const filename of new Set(filenames)) {
      if (!filename || !SAFE_FILENAME.test(filename)) continue;
      await fs.unlink(path.join(this.uploadDir, filename)).catch(() => undefined);
    }
  }

  /**
   * Confirms an upload's type from its content (browsers often send HEIC as
   * application/octet-stream) and creates a viewable rendition when needed.
   */
  private async prepareUpload(file: Express.Multer.File): Promise<{ mimeType: string; displayFilename?: string }> {
    const filePath = path.join(this.uploadDir, file.filename);
    const heif = isHeif(await readFileStart(filePath));
    let mimeType = file.mimetype;
    if (heif && !needsDisplayRendition(mimeType)) {
      mimeType = 'image/heic';
    } else if (!heif && (needsDisplayRendition(mimeType) || mimeType === 'application/octet-stream' || !mimeType)) {
      throw new Error('File is not a valid HEIC/HEIF image');
    }
    if (!needsDisplayRendition(mimeType)) return { mimeType };
    try {
      return { mimeType, displayFilename: await createDisplayRendition(this.uploadDir, file.filename) };
    } catch (error) {
      console.warn(`HEIF decode failed for ${file.filename}:`, error instanceof Error ? error.message : 'unknown error');
      throw new Error('Could not decode HEIC/HEIF image');
    }
  }

  async upload(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      if (!req.files || (Array.isArray(req.files) && req.files.length === 0)) {
        res.status(400).json({ success: false, error: 'No files uploaded' });
        return;
      }

      // Handle both single file (legacy) and multiple files
      const files = Array.isArray(req.files) ? req.files : [req.files];
      
      // Get titles from request body (can be array or single value)
      const titlesInput = req.body.title;
      const titles = Array.isArray(titlesInput) ? titlesInput : [titlesInput];

      const results = [];
      const errors = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i] as Express.Multer.File;
        let displayFilename: string | undefined;
        try {
          const requestTitle = typeof req.body.title === 'string' ? req.body.title : undefined;
          const filename = file.filename; // multer generates this
          const originalFilename = file.originalname;
          const fileSize = file.size;
          const prepared = await this.prepareUpload(file);
          const mimeType = prepared.mimeType;
          displayFilename = prepared.displayFilename;

          // Extract EXIF data
          let exifData: Record<string, unknown> | undefined;
          try {
            const filePath = path.join(this.uploadDir, filename);
            const exifRaw = await this.exifService.extractExif(filePath);
            if (exifRaw) {
              exifData = this.exifService.formatExifForDisplay(exifRaw) as Record<string, unknown>;
            }
          } catch (error) {
            // EXIF extraction failed - continue without it
            console.warn('EXIF extraction warning:', error instanceof Error ? error.message : 'unknown error');
          }

          // Generate AI description from a browser-viewable file (providers cannot read HEIC)
          let aiDescription: string | undefined;
          try {
            const viewFilename = displayFilename || filename;
            const imageBuffer = await fs.readFile(path.join(this.uploadDir, viewFilename));
            aiDescription = (await this.aiDescriptionService.generateDescription(imageBuffer, viewFilename)) || undefined;
          } catch (error) {
            // AI description generation failed - continue without it
            console.warn('AI description warning:', error instanceof Error ? error.message : 'unknown error');
          }

          const photo = await this.photoService.createPhoto({
            userId: req.user.user_id,
            filename,
            displayFilename,
            originalFilename,
            title: requestTitle || originalFilename.replace(/\.[^/.]+$/, ''),
            mimeType,
            fileSize,
            exifData,
            aiDescription,
          });

          results.push({ success: true, data: photo });
        } catch (error) {
          await this.removeFiles([file.filename, displayFilename]);
          errors.push({
            success: false,
            filename: file.originalname,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }
      }

      // Return success if at least one file was uploaded
      if (results.length > 0) {
        res.status(201).json({
          success: true,
          data: results.length === 1 ? results[0].data : results.map((r) => r.data),
          errors: errors.length > 0 ? errors : undefined,
        });
      } else {
        res.status(400).json({ success: false, error: 'All uploads failed', errors });
      }
    } catch (error) {
      console.error('Upload error:', error);
      res.status(500).json({ success: false, error: 'Upload failed' });
    }
  }

  async generate(req: Request, res: Response): Promise<void> {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'Not authenticated' });
      return;
    }

    const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    if (!prompt) {
      res.status(400).json({ success: false, error: 'A prompt is required' });
      return;
    }
    if (prompt.length > MAX_GENERATION_PROMPT_LENGTH) {
      res.status(400).json({
        success: false,
        error: `Prompt must be ${MAX_GENERATION_PROMPT_LENGTH} characters or fewer`,
      });
      return;
    }
    if (!this.imageGenerationService?.isEnabled()) {
      res.status(503).json({ success: false, error: 'Image generation is not enabled on this server' });
      return;
    }

    const clientDisconnected = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) clientDisconnected.abort();
    });

    let filename: string | undefined;
    try {
      const imageBuffer = await this.imageGenerationService.generateImage(prompt, clientDisconnected.signal);
      filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.png`;
      await fs.writeFile(path.join(this.uploadDir, filename), imageBuffer);

      const photo = await this.photoService.createPhoto({
        userId: req.user.user_id,
        filename,
        originalFilename: filename,
        title: prompt.length > 80 ? `${prompt.slice(0, 77)}...` : prompt,
        mimeType: 'image/png',
        fileSize: imageBuffer.length,
        aiDescription: `AI-generated image. Prompt: ${prompt}`,
      });

      res.status(201).json({ success: true, data: photo });
    } catch (error) {
      if (filename) await fs.unlink(path.join(this.uploadDir, filename)).catch(() => undefined);
      console.error('Image generation error:', error instanceof Error ? error.message : error);
      if (error instanceof ImageGenerationError) {
        res.status(error.status).json({ success: false, error: error.message });
      } else {
        res.status(500).json({ success: false, error: 'Image generation failed' });
      }
    }
  }

  async list(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const page = parseInt(req.query.page as string) || 1;
      const perPage = parseInt(req.query.perPage as string) || 20;
      const sortBy = (req.query.sortBy as 'upload_date' | 'created_at') || 'upload_date';
      const sortOrder = (req.query.sortOrder as 'asc' | 'desc') || 'desc';

      // Parse filter parameters
      const filters = getFilters(req);

      const { photos, total, totalPages } = await this.photoService.listPhotos(
        req.user.user_id,
        page,
        perPage,
        sortBy,
        sortOrder,
        filters
      );

      const response: PaginatedResponse<Photo> = {
        success: true,
        data: await Promise.all(photos.map((photo) => this.ensureDisplayFile(photo))),
        pagination: {
          page,
          per_page: perPage,
          total,
          total_pages: totalPages,
        },
      };

      res.status(200).json(response);
    } catch (error) {
      console.error('List photos error:', error);
      res.status(500).json({ success: false, error: 'Failed to fetch photos' });
    }
  }

  async print(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }
      const userId = req.user.user_id;
      const owner = await this.photoService.getOwnerName(userId);
      const photos: PhotoDetail[] = [];
      let page = 1;
      let totalPages: number;
      do {
        const result = await this.photoService.listPhotos(userId, page, 50, 'upload_date', 'desc', getFilters(req));
        for (const photo of result.photos) photos.push(await this.getPhotoWithExif(photo.id, userId));
        totalPages = result.totalPages;
        page++;
      } while (page <= totalPages);
      const printedAt = new Date();
      const pdf = await createPhotoPdf(photos, owner, printedAt, this.uploadDir);
      const timestamp = printedAt.toISOString().replace(/[:.]/g, '-');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Lens_Flare_photos__${timestamp}.pdf"`);
      res.send(pdf);
    } catch (error) {
      console.error('Print photos error:', error);
      res.status(500).json({ success: false, error: 'Failed to create photo PDF' });
    }
  }

  async printOne(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }
      const userId = req.user.user_id;
      let photo: PhotoDetail;
      try {
        photo = await this.getPhotoWithExif(req.params.id, userId);
      } catch {
        res.status(404).json({ success: false, error: 'Photo not found' });
        return;
      }
      const owner = await this.photoService.getOwnerName(userId);
      const printedAt = new Date();
      const pdf = await createPhotoPdf([photo], owner, printedAt, this.uploadDir);
      const timestamp = printedAt.toISOString().replace(/[:.]/g, '-');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="Lens_Flare_photo__${timestamp}.pdf"`);
      res.send(pdf);
    } catch (error) {
      console.error('Print photo error:', error);
      res.status(500).json({ success: false, error: 'Failed to create photo PDF' });
    }
  }

  async getFilterOptions(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const options = await this.photoService.getFilterOptions(req.user.user_id);

      res.status(200).json({ success: true, data: options });
    } catch (error) {
      console.error('Get filter options error:', error);
      res.status(500).json({ success: false, error: 'Failed to fetch filter options' });
    }
  }

  async getDetail(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id } = req.params;

      const photo = await this.getPhotoWithExif(id, req.user.user_id);

      res.status(200).json({ success: true, data: photo });
    } catch (error) {
      console.error('Get photo error:', error);
      res.status(404).json({ success: false, error: 'Photo not found' });
    }
  }

  async update(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id } = req.params;
      const { title, user_description, ai_description } = req.body;

      const photo = await this.photoService.updatePhoto(id, req.user.user_id, {
        title,
        userDescription: user_description,
        aiDescription: ai_description,
      });

      res.status(200).json({ success: true, data: photo });
    } catch (error) {
      console.error('Update photo error:', error);
      res.status(404).json({ success: false, error: 'Photo not found' });
    }
  }

  async delete(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id } = req.params;

      // Get photo to get filename
      const photo = await this.photoService.getPhoto(id, req.user.user_id);

      // Delete from database
      await this.photoService.deletePhoto(id, req.user.user_id);

      // Delete the original and any derived files
      await this.removeFiles(getPhotoStoredFilenames(photo));

      res.status(200).json({ success: true, message: 'Photo deleted' });
    } catch (error) {
      console.error('Delete photo error:', error);
      res.status(404).json({ success: false, error: 'Photo not found' });
    }
  }

  async addTag(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id } = req.params;
      const { tag_name } = req.body;

      if (!tag_name) {
        res.status(400).json({ success: false, error: 'Tag name is required' });
        return;
      }

      const tag = await this.photoService.addTag(id, req.user.user_id, tag_name);

      res.status(201).json({ success: true, data: tag });
    } catch (error) {
      console.error('Add tag error:', error);
      res.status(400).json({ success: false, error: 'Failed to add tag' });
    }
  }

  async removeTag(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id, tagId } = req.params;

      if (!tagId) {
        res.status(400).json({ success: false, error: 'Tag ID is required' });
        return;
      }

      await this.photoService.removeTagById(id, req.user.user_id, tagId);

      res.status(200).json({ success: true, message: 'Tag removed' });
    } catch (error) {
      console.error('Remove tag error:', error);
      res.status(400).json({ success: false, error: 'Failed to remove tag' });
    }
  }

  async serveFile(req: Request, res: Response): Promise<void> {
    try {
      const { filename } = req.params;

      // Security: only allow alphanumeric filenames (multer generates these)
      if (!SAFE_FILENAME.test(filename)) {
        res.status(400).json({ success: false, error: 'Invalid filename' });
        return;
      }

      const filePath = path.join(this.uploadDir, filename);

      // Prevent directory traversal
      if (!filePath.startsWith(this.uploadDir)) {
        res.status(403).json({ success: false, error: 'Forbidden' });
        return;
      }

      res.sendFile(filePath);
    } catch (error) {
      console.error('Serve file error:', error);
      res.status(404).json({ success: false, error: 'File not found' });
    }
  }

  async replacePhoto(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id } = req.params;

      if (!req.file) {
        res.status(400).json({ success: false, error: 'No file uploaded' });
        return;
      }

      const editedFilename = req.file.filename;
      const editedPath = path.join(this.uploadDir, editedFilename);
      let existingPhoto: Photo;
      try {
        existingPhoto = await this.photoService.getPhoto(id, req.user.user_id);
      } catch {
        await this.removeFiles([editedFilename]);
        res.status(404).json({ success: false, error: 'Photo not found' });
        return;
      }

      // The original is kept; the edit is stored as a separate version carrying the original's EXIF.
      try {
        const edited = await fs.readFile(editedPath);
        const { format } = await sharp(edited).metadata();
        if (format === 'jpeg' && SAFE_FILENAME.test(existingPhoto.filename)) {
          const withExif = await copyExifToEditedJpeg(path.join(this.uploadDir, existingPhoto.filename), edited);
          if (withExif !== edited) await fs.writeFile(editedPath, withExif);
        }
      } catch {
        await this.removeFiles([editedFilename]);
        res.status(400).json({ success: false, error: 'Edited file is not a valid image' });
        return;
      }

      const aiDescription = await this.describe(editedFilename);
      let updatedPhoto: Photo;
      try {
        updatedPhoto = await this.photoService.setEditedFile(id, req.user.user_id, editedFilename, aiDescription);
      } catch (error) {
        await this.removeFiles([editedFilename]);
        throw error;
      }
      if (existingPhoto.edited_filename !== editedFilename) await this.removeFiles([existingPhoto.edited_filename]);

      res.status(200).json({ success: true, data: updatedPhoto });
    } catch (error) {
      console.error('Replace photo error:', error);
      res.status(500).json({ success: false, error: 'Failed to replace photo' });
    }
  }

  async revert(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      let photo: Photo;
      try {
        photo = await this.photoService.getPhoto(req.params.id, req.user.user_id);
      } catch {
        res.status(404).json({ success: false, error: 'Photo not found' });
        return;
      }
      if (!photo.edited_filename) {
        res.status(200).json({ success: true, data: photo });
        return;
      }

      const aiDescription = await this.describe(photo.display_filename || photo.filename);
      const reverted = await this.photoService.setEditedFile(photo.id, req.user.user_id, null, aiDescription);
      await this.removeFiles([photo.edited_filename]);
      res.status(200).json({ success: true, data: reverted });
    } catch (error) {
      console.error('Revert photo error:', error);
      res.status(500).json({ success: false, error: 'Failed to revert photo' });
    }
  }

  private async describe(filename: string): Promise<string | undefined> {
    try {
      const imageBuffer = await fs.readFile(path.join(this.uploadDir, filename));
      return (await this.aiDescriptionService.generateDescription(imageBuffer, filename)) || undefined;
    } catch (error) {
      console.warn('AI description warning:', error instanceof Error ? error.message : 'unknown error');
      return undefined;
    }
  }

  async export(req: Request, res: Response): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({ success: false, error: 'Not authenticated' });
        return;
      }

      const { id } = req.params;
      const { format = 'jpeg', quality = 80, watermarkText, resize } = req.body as {
        format?: string;
        quality?: number;
        watermarkText?: unknown;
        resize?: unknown;
      };

      // Validate format
      const validFormats = ['jpeg', 'png', 'webp', 'avif', 'tiff'];
      if (!validFormats.includes(format)) {
        res.status(400).json({ success: false, error: 'Invalid export format' });
        return;
      }

      if (watermarkText !== undefined && (
        typeof watermarkText !== 'string' ||
        watermarkText.length > MAX_WATERMARK_LENGTH ||
        /[\x00-\x1f\x7f]/.test(watermarkText)
      )) {
        res.status(400).json({ success: false, error: 'Invalid watermark text' });
        return;
      }

      let resizeDimensions: { width: number; height: number } | undefined;
      if (resize !== undefined && resize !== null) {
        const { width, height } = resize as { width?: unknown; height?: unknown };
        const isValidDimension = (value: unknown): value is number =>
          typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_EXPORT_DIMENSION;
        if (typeof resize !== 'object' || !isValidDimension(width) || !isValidDimension(height)) {
          res.status(400).json({ success: false, error: 'Invalid resize dimensions' });
          return;
        }
        resizeDimensions = { width, height };
      }

      // Validate quality (1-100)
      const qualityValue = Math.max(1, Math.min(100, quality || 80));

      // Get photo details
      const photo = await this.photoService.getPhoto(id, req.user.user_id);
      if (!photo) {
        res.status(404).json({ success: false, error: 'Photo not found' });
        return;
      }

      // Export from the latest full-quality version (an edit, else the original)
      const contentFilename = getPhotoContentFilename(photo);
      if (!SAFE_FILENAME.test(contentFilename)) {
        res.status(404).json({ success: false, error: 'Photo file not found' });
        return;
      }
      const imageBuffer = await readProcessableImage(path.join(this.uploadDir, contentFilename));

      // Convert and export
      let exportBuffer: Buffer;
      let contentType: string;
      let fileExtension: string;

      // Resize before watermarking so the watermark is sized relative to the output
      let sourceBuffer: Buffer = imageBuffer;
      if (resizeDimensions) {
        sourceBuffer = await sharp(imageBuffer)
          .rotate()
          .resize(resizeDimensions.width, resizeDimensions.height, { fit: 'fill' })
          .toBuffer();
      }

      const sharpImage = sharp(sourceBuffer);
      if (typeof watermarkText === 'string' && watermarkText.trim()) {
        await addWatermark(sharpImage, watermarkText.trim());
      }

      switch (format) {
        case 'png':
          contentType = 'image/png';
          fileExtension = 'png';
          exportBuffer = await sharpImage.png().toBuffer();
          break;

        case 'webp':
          contentType = 'image/webp';
          fileExtension = 'webp';
          exportBuffer = await sharpImage.webp({ quality: qualityValue }).toBuffer();
          break;

        case 'avif':
          contentType = 'image/avif';
          fileExtension = 'avif';
          exportBuffer = await sharpImage.avif({ quality: qualityValue }).toBuffer();
          break;

        case 'tiff':
          contentType = 'image/tiff';
          fileExtension = 'tiff';
          exportBuffer = await sharpImage.tiff().toBuffer();
          break;

        case 'jpeg':
        default:
          contentType = 'image/jpeg';
          fileExtension = 'jpeg';
          exportBuffer = await sharpImage.jpeg({ quality: qualityValue, progressive: true }).toBuffer();
          break;
      }

      // Send file for download
      const filename = `${photo.title || 'photo'}-${Date.now()}.${fileExtension}`;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', exportBuffer.length);
      res.send(exportBuffer);
    } catch (error) {
      console.error('Export error:', error);
      res.status(500).json({ success: false, error: 'Export failed' });
    }
  }
}
