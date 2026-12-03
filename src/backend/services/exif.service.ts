import ExifParser from 'exif-parser';
import exifr from 'exifr';
import fs from 'fs/promises';
import { isHeif, readHeifMetadata } from './heif.service.js';

/** Both EXIF parsers expect JPEG input, so a HEIF EXIF block is wrapped in a minimal JPEG. */
function wrapExifInJpeg(exif: Buffer): Buffer {
  const header = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(Math.min(exif.length + 2, 0xffff), 4);
  return Buffer.concat([header, exif, Buffer.from([0xff, 0xd9])]);
}

export interface ExifData {
  make?: string;
  model?: string;
  dateTime?: string;
  dateDigitized?: string;
  dateModified?: string;
  orientation?: number;
  xResolution?: number;
  yResolution?: number;
  software?: string;
  // Camera settings
  exposureTime?: number;
  fNumber?: number;
  iso?: number;
  focusDistance?: number;
  // Lens info
  focalLength?: number;
  focalLengthIn35mm?: number;
  lensModel?: string;
  // GPS
  gpsLatitude?: number;
  gpsLongitude?: number;
  gpsAltitude?: number;
  // Other
  flash?: number;
  whiteBalance?: number;
  meteringMode?: number;
  exposureProgram?: number;
}

export class ExifService {
  /**
   * Extract EXIF data from a file path
   */
  async extractExif(filePath: string): Promise<ExifData | null> {
    try {
      let buffer: Buffer = await fs.readFile(filePath);
      if (isHeif(buffer)) {
        const { exif } = readHeifMetadata(buffer);
        if (!exif) throw new Error('HEIF file has no Exif item');
        buffer = wrapExifInJpeg(exif);
      }
      let tags: Record<string, unknown>;
      let rawTags: Record<string, unknown>;
      try {
        tags = ExifParser.create(buffer).parse().tags;
        rawTags = ExifParser.create(buffer).enableSimpleValues(false).parse().tags;
      } catch (error) {
        // Some cameras write invalid optional IFD pointers; retain their readable tags.
        const options = { translateValues: false, reviveValues: false, silentErrors: false, interop: false };
        const recovered: unknown = await exifr.parse(buffer, options);
        if (!recovered || typeof recovered !== 'object' || Array.isArray(recovered) || Object.keys(recovered).length === 0) {
          throw error;
        }
        rawTags = recovered as Record<string, unknown>;
        tags = {
          ...rawTags,
          GPSLatitude: rawTags.latitude,
          GPSLongitude: rawTags.longitude,
        };
        console.warn(`Recovered EXIF data in ${filePath} using fallback parser:`, error instanceof Error ? error.message : 'unknown error');
      }

      if (Object.keys(tags).length === 0) {
        return null;
      }

      return {
        make: tags.Make ? String(tags.Make) : undefined,
        model: tags.Model ? String(tags.Model) : undefined,
        dateTime: typeof rawTags.DateTimeOriginal === 'string' ? rawTags.DateTimeOriginal : undefined,
        dateDigitized: typeof rawTags.CreateDate === 'string' ? rawTags.CreateDate : undefined,
        dateModified: typeof rawTags.ModifyDate === 'string' ? rawTags.ModifyDate : undefined,
        orientation: tags.Orientation ? Number(tags.Orientation) : undefined,
        xResolution: tags.XResolution ? Number(tags.XResolution) : undefined,
        yResolution: tags.YResolution ? Number(tags.YResolution) : undefined,
        software: tags.Software ? String(tags.Software) : undefined,
        exposureTime: tags.ExposureTime ? Number(tags.ExposureTime) : undefined,
        fNumber: tags.FNumber ? Number(tags.FNumber) : undefined,
        iso: tags.ISO || tags.ISOSpeedRatings ? Number(tags.ISO || tags.ISOSpeedRatings) : undefined,
        focusDistance: tags.SubjectDistance ? Number(tags.SubjectDistance) : undefined,
        focalLength: tags.FocalLength ? Number(tags.FocalLength) : undefined,
        focalLengthIn35mm: tags.FocalLengthIn35mmFormat || tags.FocalLengthIn35mmFilm ? Number(tags.FocalLengthIn35mmFormat || tags.FocalLengthIn35mmFilm) : undefined,
        lensModel: tags.LensModel ? String(tags.LensModel) : undefined,
        gpsLatitude: tags.GPSLatitude ? Number(tags.GPSLatitude) : undefined,
        gpsLongitude: tags.GPSLongitude ? Number(tags.GPSLongitude) : undefined,
        gpsAltitude: tags.GPSAltitude ? Number(tags.GPSAltitude) : undefined,
        flash: typeof tags.Flash === 'number' ? tags.Flash : undefined,
        whiteBalance: tags.WhiteBalance ? Number(tags.WhiteBalance) : undefined,
        meteringMode: tags.MeteringMode ? Number(tags.MeteringMode) : undefined,
        exposureProgram: tags.ExposureProgram ? Number(tags.ExposureProgram) : undefined,
      };
    } catch (error) {
      // EXIF extraction failed - not all image formats have EXIF data
      console.debug(`No EXIF data found in ${filePath}:`, error instanceof Error ? error.message : 'unknown error');
      return null;
    }
  }

  /**
   * Format EXIF data for display
   */
  formatExifForDisplay(exif: ExifData): Record<string, string> {
    const formatted: Record<string, string> = {};

    if (exif.make) formatted['Camera Make'] = exif.make;
    if (exif.model) formatted['Camera Model'] = exif.model;
    if (exif.lensModel) formatted['Lens'] = exif.lensModel;

    const formatDate = (value: string) => {
      const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})$/.exec(value);
      return match ? `${match[1]}-${match[2]}-${match[3]} ${match[4]} (camera time; timezone not shown)` : value;
    };
    if (exif.dateTime) formatted['Date Taken'] = formatDate(exif.dateTime);
    if (exif.dateDigitized) formatted['Date Digitized'] = formatDate(exif.dateDigitized);
    if (exif.dateModified) formatted['Date Modified'] = formatDate(exif.dateModified);

    if (exif.exposureTime) {
      // Format shutter speed (e.g., 1/200)
      const shutter = exif.exposureTime < 1 ? `1/${Math.round(1 / exif.exposureTime)}` : `${exif.exposureTime}"`;
      formatted['Shutter Speed'] = shutter;
    }

    if (exif.fNumber) formatted['Aperture'] = `f/${exif.fNumber.toFixed(1)}`;
    if (exif.iso) formatted['ISO'] = String(exif.iso);
    if (exif.focalLength) formatted['Focal Length'] = `${exif.focalLength}mm`;

    if (exif.xResolution && exif.yResolution) {
      formatted['Resolution'] = `${exif.xResolution}×${exif.yResolution} dpi`;
    }

    if (exif.software) formatted['Software'] = exif.software;

    // Flash status
    if (typeof exif.flash === 'number') {
      const flashStatus = exif.flash & 1 ? 'Fired' : 'Did not fire';
      formatted['Flash'] = flashStatus;
    }

    // GPS coordinates
    if (exif.gpsLatitude && exif.gpsLongitude) {
      formatted['GPS Latitude'] = exif.gpsLatitude.toFixed(6);
      formatted['GPS Longitude'] = exif.gpsLongitude.toFixed(6);
      if (exif.gpsAltitude) {
        formatted['GPS Altitude'] = `${exif.gpsAltitude}m`;
      }
    }

    return formatted;
  }
}
