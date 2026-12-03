interface PhotoFiles {
  filename: string;
  display_filename: string | null;
  edited_filename: string | null;
}

/** File shown in the browser: the latest edit, else a viewable rendition, else the original. */
export function getPhotoViewFilename(photo: PhotoFiles): string {
  return photo.edited_filename || photo.display_filename || photo.filename;
}

/** Full-quality source for exports: the latest edit, else the original. */
export function getPhotoContentFilename(photo: PhotoFiles): string {
  return photo.edited_filename || photo.filename;
}

export function getPhotoStoredFilenames(photo: PhotoFiles): string[] {
  return [...new Set([photo.filename, photo.display_filename, photo.edited_filename].filter((name): name is string => !!name))];
}
