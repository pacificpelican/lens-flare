import React, { useRef, useState, useEffect, useCallback } from 'react';
import { DEFAULT_LENS_FLARE, LensFlareSettings, LensFlareStyle, drawLensFlare } from './lensFlare';
import './ImageEditor.css';

interface ImageEditorProps {
  imageUrl: string;
  /** Format of the saved edit; PNG keeps graphics and transparency-free screenshots lossless. */
  outputType?: 'image/jpeg' | 'image/png';
  onClose: () => void;
  onSave: (editedImageBlob: Blob) => void | Promise<void>;
}

type FilterType = 'none' | 'grayscale' | 'sepia' | 'blur' | 'sharpen';

interface EditState {
  brightness: number;
  contrast: number;
  rotation: number;
  filter: FilterType;
  /** Blur radius in preview pixels. */
  blurAmount: number;
  saturation: number;
  hue: number;
  scale: number;
  cropRect: { x: number; y: number; width: number; height: number } | null;
  flare: LensFlareSettings;
}

interface HistoryEntry {
  state: EditState;
  timestamp: number;
}

interface CropSelectRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const CROP_CANVAS_WIDTH = 600;
const PREVIEW_MAX_WIDTH = 600;
// Effect radii are in preview pixels and scaled up for full-size saves
const DEFAULT_BLUR_AMOUNT = 3;
const MAX_BLUR_AMOUNT = 25;
const SHARPEN_RADIUS = 1;
const SHARPEN_AMOUNT = 0.8;
// Browser canvas limits; 64 MP covers current high-resolution cameras.
const MAX_SAVE_SIDE = 16384;
const MAX_SAVE_PIXELS = 64_000_000;

/** Whether a rotation in degrees (any sign) turns the photo on its side. */
export function isQuarterTurn(rotation: number): boolean {
  return Math.abs(rotation) % 180 === 90;
}

/** Full resolution of the (cropped) photo, reduced only if the browser could not hold it in a canvas. */
export function getSaveWidth(width: number, height: number): number {
  const factor = Math.min(1, MAX_SAVE_SIDE / width, MAX_SAVE_SIDE / height, Math.sqrt(MAX_SAVE_PIXELS / (width * height)));
  return Math.floor(width * factor);
}

const FLARE_STYLES: Array<{ style: LensFlareStyle; label: string }> = [
  { style: 'none', label: 'None' },
  { style: 'classic', label: 'Classic' },
  { style: 'anamorphic', label: 'Anamorphic' },
  { style: 'starburst', label: 'Starburst' },
];

export const ImageEditor: React.FC<ImageEditorProps> = ({ imageUrl, outputType = 'image/jpeg', onClose, onSave }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cropCanvasRef = useRef<HTMLCanvasElement>(null);
  const cropAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Current edit state
  const [currentState, setCurrentState] = useState<EditState>({
    brightness: 100,
    contrast: 100,
    rotation: 0,
    filter: 'none',
    blurAmount: DEFAULT_BLUR_AMOUNT,
    saturation: 100,
    hue: 0,
    scale: 1,
    cropRect: null,
    flare: DEFAULT_LENS_FLARE,
  });

  // Undo/Redo history
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);

  // Crop mode
  const [cropMode, setCropMode] = useState(false);
  const [cropSelect, setCropSelect] = useState<CropSelectRect | null>(null);
  const [isSelectingCrop, setIsSelectingCrop] = useState(false);

  // Aspect ratio for crop
  const [cropAspectRatio, setCropAspectRatio] = useState<'free' | '1:1' | '16:9' | '4:3'>('free');

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      setImage(img);
      const initialState: EditState = { ...currentState };
      // Set state first, then draw after state is updated
      setHistory([{ state: initialState, timestamp: Date.now() }]);
      setHistoryIndex(0);
      setIsLoading(false);
    };
    img.onerror = () => {
      setIsLoading(false);
      console.error('Failed to load image');
    };
    img.src = imageUrl;
  }, [imageUrl]);

  // Draw image whenever image or current state changes
  useEffect(() => {
    if (image && canvasRef.current) {
      drawImage(image, currentState);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, currentState, cropMode]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeydown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (e.key === 'z' && !e.shiftKey) {
          e.preventDefault();
          undo();
        } else if (e.key === 'z' && e.shiftKey) {
          e.preventDefault();
          redo();
        } else if (e.key === 'y') {
          e.preventDefault();
          redo();
        }
      }
      if (e.key === 'Escape' && cropMode) {
        setCropMode(false);
        setIsSelectingCrop(false);
        setCropSelect(null);
      }
    };

    window.addEventListener('keydown', handleKeydown);
    return () => window.removeEventListener('keydown', handleKeydown);
  }, [cropMode, historyIndex]);

  const addToHistory = (newState: EditState) => {
    // Remove any redo history when making new edits
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push({ state: newState, timestamp: Date.now() });
    setHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
  };

  const undo = () => {
    if (historyIndex > 0) {
      const newIndex = historyIndex - 1;
      setHistoryIndex(newIndex);
      const previousState = history[newIndex].state;
      setCurrentState(previousState);
      if (image) drawImage(image, previousState);
    }
  };

  const redo = () => {
    if (historyIndex < history.length - 1) {
      const newIndex = historyIndex + 1;
      setHistoryIndex(newIndex);
      const nextState = history[newIndex].state;
      setCurrentState(nextState);
      if (image) drawImage(image, nextState);
    }
  };

  const updateState = (updates: Partial<EditState>) => {
    const newState = { ...currentState, ...updates };
    setCurrentState(newState);
    if (image) drawImage(image, newState);
    addToHistory(newState);
  };

  const rgbToHsl = (r: number, g: number, b: number): [number, number, number] => {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r:
          h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
          break;
        case g:
          h = ((b - r) / d + 2) / 6;
          break;
        case b:
          h = ((r - g) / d + 4) / 6;
          break;
      }
    }

    return [h * 360, s * 100, l * 100];
  };

  const hslToRgb = (h: number, s: number, l: number): [number, number, number] => {
    h = h % 360;
    s /= 100;
    l /= 100;

    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r = 0;
    let g = 0;
    let b = 0;

    if (h < 60) {
      r = c;
      g = x;
    } else if (h < 120) {
      r = x;
      g = c;
    } else if (h < 180) {
      g = c;
      b = x;
    } else if (h < 240) {
      g = x;
      b = c;
    } else if (h < 300) {
      r = x;
      b = c;
    } else {
      r = c;
      b = x;
    }

    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  };

  const getSourceRegion = (img: HTMLImageElement, state: EditState): CropSelectRect =>
    state.cropRect ?? { x: 0, y: 0, width: img.width, height: img.height };

  /** Size of the finished photo: the crop region, with sides swapped when turned 90°. */
  const getOutputSize = (img: HTMLImageElement, state: EditState) => {
    const region = getSourceRegion(img, state);
    return isQuarterTurn(state.rotation)
      ? { width: region.height, height: region.width }
      : { width: region.width, height: region.height };
  };

  const drawImage = (img: HTMLImageElement, state: EditState) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Size the canvas from the cropped, rotated region so the aspect ratio is preserved
    const { width } = getOutputSize(img, state);
    renderEdit(canvas, img, state, Math.min(width * state.scale, PREVIEW_MAX_WIDTH));
  };

  /** Renders the edits into `canvas` at `outputWidth`; the preview and the saved file share this. */
  const renderEdit = (canvas: HTMLCanvasElement, img: HTMLImageElement, state: EditState, outputWidth: number) => {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas is not available');

    const region = getSourceRegion(img, state);
    const output = getOutputSize(img, state);
    const quarterTurn = isQuarterTurn(state.rotation);
    canvas.width = Math.max(1, Math.round(outputWidth));
    canvas.height = Math.max(1, Math.round((outputWidth / output.width) * output.height));
    // Before rotation the image's sides are swapped relative to the canvas on quarter turns
    const drawWidth = quarterTurn ? canvas.height : canvas.width;
    const drawHeight = quarterTurn ? canvas.width : canvas.height;
    // Effects are sized for the preview, then scaled so the saved file looks the same
    const effectScale = canvas.width / Math.min(output.width, PREVIEW_MAX_WIDTH);

    // Clear canvas
    ctx.fillStyle = '#f3f4f6';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Save and apply transformations
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((state.rotation * Math.PI) / 180);
    ctx.drawImage(img, region.x, region.y, region.width, region.height, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    ctx.restore();

    // Drawn in canvas space so it lands where the user clicked, and before the
    // adjustments so they affect the flare like light captured by the lens
    drawLensFlare(ctx, canvas.width, canvas.height, state.flare);

    // Get image data for pixel manipulation
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;

    const brightnessMultiplier = state.brightness / 100;
    const contrastMultiplier = (state.contrast - 100) / 100;
    const saturationMultiplier = state.saturation / 100;
    const hueShift = state.hue;

    // Apply adjustments to each pixel
    for (let i = 0; i < data.length; i += 4) {
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];

      // Apply brightness
      r *= brightnessMultiplier;
      g *= brightnessMultiplier;
      b *= brightnessMultiplier;

      // Apply contrast
      r = r + contrastMultiplier * (r - 128);
      g = g + contrastMultiplier * (g - 128);
      b = b + contrastMultiplier * (b - 128);

      // Apply saturation
      const gray = r * 0.299 + g * 0.587 + b * 0.114;
      r = gray + (r - gray) * saturationMultiplier;
      g = gray + (g - gray) * saturationMultiplier;
      b = gray + (b - gray) * saturationMultiplier;

      // Apply hue shift
      if (hueShift !== 0) {
        const hsl = rgbToHsl(r, g, b);
        hsl[0] = (hsl[0] + hueShift) % 360;
        const rgb = hslToRgb(hsl[0], hsl[1], hsl[2]);
        r = rgb[0];
        g = rgb[1];
        b = rgb[2];
      }

      data[i] = Math.min(255, Math.max(0, r));
      data[i + 1] = Math.min(255, Math.max(0, g));
      data[i + 2] = Math.min(255, Math.max(0, b));
    }

    // Apply filter
    if (state.filter === 'grayscale') {
      for (let i = 0; i < data.length; i += 4) {
        const gray = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        data[i] = gray;
        data[i + 1] = gray;
        data[i + 2] = gray;
      }
    } else if (state.filter === 'sepia') {
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        data[i] = Math.min(255, r * 0.393 + g * 0.769 + b * 0.189);
        data[i + 1] = Math.min(255, r * 0.349 + g * 0.686 + b * 0.168);
        data[i + 2] = Math.min(255, r * 0.272 + g * 0.534 + b * 0.131);
      }
    } else if (state.filter === 'blur') {
      const radius = Math.max(1, Math.round(state.blurAmount * effectScale));
      ctx.putImageData(applyGaussianBlur(imageData, canvas.width, canvas.height, radius), 0, 0);
      return;
    } else if (state.filter === 'sharpen') {
      const radius = Math.max(1, Math.round(SHARPEN_RADIUS * effectScale));
      ctx.putImageData(applyUnsharpMask(imageData, canvas.width, canvas.height, radius), 0, 0);
      return;
    }

    ctx.putImageData(imageData, 0, 0);
  };

  // Three box passes closely approximate a smooth Gaussian blur
  const applyGaussianBlur = (imageData: ImageData, width: number, height: number, radius: number): ImageData => {
    let blurred = imageData;
    for (let pass = 0; pass < 3; pass++) blurred = applyBoxBlur(blurred, width, height, radius);
    return blurred;
  };

  /** Sharpens by boosting the difference from a blurred copy; edges are handled by the blur's clamping. */
  const applyUnsharpMask = (imageData: ImageData, width: number, height: number, radius: number): ImageData => {
    const data = imageData.data;
    const blurred = applyGaussianBlur(imageData, width, height, radius).data;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = data[i] + SHARPEN_AMOUNT * (data[i] - blurred[i]);
      data[i + 1] = data[i + 1] + SHARPEN_AMOUNT * (data[i + 1] - blurred[i + 1]);
      data[i + 2] = data[i + 2] + SHARPEN_AMOUNT * (data[i + 2] - blurred[i + 2]);
    }
    return imageData;
  };

  const applyBoxBlur = (
    imageData: ImageData,
    width: number,
    height: number,
    radius: number
  ): ImageData => {
    const data = imageData.data;
    const output = new ImageData(width, height);
    const outData = output.data;
    const horizontal = new Uint8ClampedArray(data.length);
    const size = radius * 2 + 1;
    const clamp = (value: number, max: number) => (value < 0 ? 0 : value > max ? max : value);

    // A box blur is separable: blur rows, then columns, using running sums so the
    // cost does not grow with the radius (needed for full-resolution saves).
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dx = -radius; dx <= radius; dx++) sum += data[(row + clamp(dx, width - 1)) * 4 + c];
        for (let x = 0; x < width; x++) {
          horizontal[(row + x) * 4 + c] = sum / size;
          sum += data[(row + clamp(x + radius + 1, width - 1)) * 4 + c] - data[(row + clamp(x - radius, width - 1)) * 4 + c];
        }
      }
    }

    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dy = -radius; dy <= radius; dy++) sum += horizontal[(clamp(dy, height - 1) * width + x) * 4 + c];
        for (let y = 0; y < height; y++) {
          outData[(y * width + x) * 4 + c] = sum / size;
          sum += horizontal[(clamp(y + radius + 1, height - 1) * width + x) * 4 + c] - horizontal[(clamp(y - radius, height - 1) * width + x) * 4 + c];
        }
      }
    }

    return output;
  };

  const drawCropOverlay = () => {
    if (!cropMode || !cropCanvasRef.current || !image) return;

    const canvas = cropCanvasRef.current;
    const region = getSourceRegion(image, currentState);
    canvas.width = CROP_CANVAS_WIDTH;
    canvas.height = (CROP_CANVAS_WIDTH / region.width) * region.height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawSource = () =>
      ctx.drawImage(
        image,
        region.x,
        region.y,
        region.width,
        region.height,
        0,
        0,
        canvas.width,
        canvas.height
      );

    // Draw the image, dimmed
    drawSource();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (cropSelect && cropSelect.width > 0 && cropSelect.height > 0) {
      // Redraw the selected area at full brightness
      ctx.save();
      ctx.beginPath();
      ctx.rect(cropSelect.x, cropSelect.y, cropSelect.width, cropSelect.height);
      ctx.clip();
      drawSource();
      ctx.restore();

      // Draw border around crop area
      ctx.strokeStyle = '#7c3aed';
      ctx.lineWidth = 2;
      ctx.strokeRect(cropSelect.x, cropSelect.y, cropSelect.width, cropSelect.height);

      // Draw corner handles
      const handleSize = 8;
      ctx.fillStyle = '#7c3aed';
      ctx.fillRect(cropSelect.x - handleSize / 2, cropSelect.y - handleSize / 2, handleSize, handleSize);
      ctx.fillRect(cropSelect.x + cropSelect.width - handleSize / 2, cropSelect.y - handleSize / 2, handleSize, handleSize);
      ctx.fillRect(cropSelect.x - handleSize / 2, cropSelect.y + cropSelect.height - handleSize / 2, handleSize, handleSize);
      ctx.fillRect(
        cropSelect.x + cropSelect.width - handleSize / 2,
        cropSelect.y + cropSelect.height - handleSize / 2,
        handleSize,
        handleSize
      );
    }
  };

  useEffect(() => {
    drawCropOverlay();
  }, [cropMode, cropSelect, image, currentState.cropRect]);

  const getCropPoint = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = cropCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;

    // The canvas may be displayed at a different size than its pixel size
    const x = ((e.clientX - rect.left) * canvas.width) / rect.width;
    const y = ((e.clientY - rect.top) * canvas.height) / rect.height;
    return {
      x: Math.min(canvas.width, Math.max(0, x)),
      y: Math.min(canvas.height, Math.max(0, y)),
    };
  };

  const handleCropStart = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!cropMode) return;
    const point = getCropPoint(e);
    if (!point) return;

    cropAnchorRef.current = point;
    setCropSelect({ x: point.x, y: point.y, width: 0, height: 0 });
    setIsSelectingCrop(true);
  };

  const handleCropMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const anchor = cropAnchorRef.current;
    const canvas = cropCanvasRef.current;
    if (!isSelectingCrop || !anchor || !canvas) return;

    const point = getCropPoint(e);
    if (!point) return;

    const dirX = point.x >= anchor.x ? 1 : -1;
    const dirY = point.y >= anchor.y ? 1 : -1;
    let width = Math.abs(point.x - anchor.x);
    let height = Math.abs(point.y - anchor.y);

    // Apply aspect ratio constraint
    if (cropAspectRatio !== 'free') {
      const ratios: Record<string, number> = { '1:1': 1, '16:9': 16 / 9, '4:3': 4 / 3 };
      const ratio = ratios[cropAspectRatio];

      if (height === 0 || width / height > ratio) {
        height = width / ratio;
      } else {
        width = height * ratio;
      }

      // Keep the constrained rectangle inside the image
      const maxWidth = dirX > 0 ? canvas.width - anchor.x : anchor.x;
      const maxHeight = dirY > 0 ? canvas.height - anchor.y : anchor.y;
      const fit = Math.min(1, maxWidth / width || 1, maxHeight / height || 1);
      width *= fit;
      height *= fit;
    }

    setCropSelect({
      x: dirX > 0 ? anchor.x : anchor.x - width,
      y: dirY > 0 ? anchor.y : anchor.y - height,
      width,
      height,
    });
  };

  const handleCropEnd = () => {
    setIsSelectingCrop(false);
  };

  const applyCrop = () => {
    const canvas = cropCanvasRef.current;
    if (!cropSelect || !image || !canvas) return;
    if (cropSelect.width < 1 || cropSelect.height < 1) return;

    // Convert crop canvas coordinates to original image coordinates,
    // relative to the region currently being shown
    const region = getSourceRegion(image, currentState);
    const scale = region.width / canvas.width;
    const cropRect = {
      x: region.x + cropSelect.x * scale,
      y: region.y + cropSelect.y * scale,
      width: cropSelect.width * scale,
      height: cropSelect.height * scale,
    };

    updateState({ cropRect });
    setCropMode(false);
    setCropSelect(null);
  };

  const handleRotation = (degrees: number) => {
    const newRotation = (currentState.rotation + degrees) % 360;
    updateState({ rotation: newRotation });
  };

  const handleReset = () => {
    const resetState: EditState = {
      brightness: 100,
      contrast: 100,
      rotation: 0,
      filter: 'none',
      blurAmount: DEFAULT_BLUR_AMOUNT,
      saturation: 100,
      hue: 0,
      scale: 1,
      cropRect: null,
      flare: DEFAULT_LENS_FLARE,
    };
    setCurrentState(resetState);
    if (image) drawImage(image, resetState);
    setHistory([{ state: resetState, timestamp: Date.now() }]);
    setHistoryIndex(0);
    setCropMode(false);
    setCropSelect(null);
  };

  const handleSave = async () => {
    if (!image) return;
    setIsSaving(true);
    setSaveError(null);
    const canvas = document.createElement('canvas');
    try {
      // Let "Saving..." render before the full-size processing blocks the page
      await new Promise((resolve) => setTimeout(resolve, 0));
      const output = getOutputSize(image, currentState);
      renderEdit(canvas, image, currentState, getSaveWidth(output.width, output.height));
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, outputType, outputType === 'image/jpeg' ? 0.95 : undefined)
      );
      if (!blob) throw new Error('Could not encode the edited image');
      await onSave(blob);
    } catch (error) {
      console.error('Failed to render edited photo:', error);
      setSaveError('Could not save the full-size photo. Try again, or crop it smaller.');
    } finally {
      // Release the full-size canvas memory right away
      canvas.width = 0;
      canvas.height = 0;
      setIsSaving(false);
    }
  };

  const handleZoom = (direction: 'in' | 'out') => {
    const newScale = direction === 'in' ? Math.min(2, currentState.scale + 0.2) : Math.max(0.5, currentState.scale - 0.2);
    updateState({ scale: newScale });
  };

  const updateFlare = (updates: Partial<LensFlareSettings>) => {
    updateState({ flare: { ...currentState.flare, ...updates } });
  };

  const handlePlaceFlare = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (currentState.flare.style === 'none') return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    updateFlare({
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    });
  };

  if (isLoading) {
    return (
      <div className="image-editor-overlay">
        <div className="image-editor">
          <div className="editor-loading">Loading image...</div>
        </div>
      </div>
    );
  }

  const canUndo = historyIndex > 0;
  const canRedo = historyIndex < history.length - 1;

  return (
    <div className="image-editor-overlay">
      <div className="image-editor">
        <div className="editor-header">
          <h2>Edit Photo</h2>
          <div className="header-actions">
            <button
              className="editor-history-btn"
              onClick={undo}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
            >
              ↶
            </button>
            <button
              className="editor-history-btn"
              onClick={redo}
              disabled={!canRedo}
              title="Redo (Ctrl+Y)"
            >
              ↷
            </button>
          </div>
          <button className="editor-close" onClick={onClose} title="Close editor">
            ✕
          </button>
        </div>

        <div className="editor-content">
          <div className="editor-canvas-wrapper">
            {cropMode ? (
              <canvas
                ref={cropCanvasRef}
                className="editor-canvas crop-mode"
                onMouseDown={handleCropStart}
                onMouseMove={handleCropMove}
                onMouseUp={handleCropEnd}
                onMouseLeave={handleCropEnd}
              />
            ) : (
              <canvas
                ref={canvasRef}
                className={`editor-canvas ${currentState.flare.style !== 'none' ? 'flare-mode' : ''}`}
                onClick={handlePlaceFlare}
                title={currentState.flare.style !== 'none' ? 'Click to move the light source' : undefined}
              />
            )}
          </div>

          <div className="editor-toolbar">
            {/* Crop Mode UI */}
            {cropMode && (
              <div className="toolbar-section crop-section">
                <h4>Crop Image</h4>
                <div className="aspect-ratio-buttons">
                  <button
                    className={`aspect-btn ${cropAspectRatio === 'free' ? 'active' : ''}`}
                    onClick={() => setCropAspectRatio('free')}
                  >
                    Free
                  </button>
                  <button
                    className={`aspect-btn ${cropAspectRatio === '1:1' ? 'active' : ''}`}
                    onClick={() => setCropAspectRatio('1:1')}
                  >
                    1:1
                  </button>
                  <button
                    className={`aspect-btn ${cropAspectRatio === '16:9' ? 'active' : ''}`}
                    onClick={() => setCropAspectRatio('16:9')}
                  >
                    16:9
                  </button>
                  <button
                    className={`aspect-btn ${cropAspectRatio === '4:3' ? 'active' : ''}`}
                    onClick={() => setCropAspectRatio('4:3')}
                  >
                    4:3
                  </button>
                </div>
                <button
                  className="btn btn-primary btn-full"
                  onClick={applyCrop}
                  disabled={!cropSelect || cropSelect.width < 1 || cropSelect.height < 1}
                >
                  Apply Crop
                </button>
              </div>
            )}

            {/* Adjustments */}
            {!cropMode && (
              <>
                <div className="toolbar-section">
                  <h4>Adjustments</h4>

                  <div className="slider-group">
                    <label>Brightness</label>
                    <input
                      type="range"
                      min="0"
                      max="200"
                      value={currentState.brightness}
                      onChange={(e) => updateState({ brightness: Number(e.target.value) })}
                      className="slider"
                    />
                    <span className="slider-value">{currentState.brightness}%</span>
                  </div>

                  <div className="slider-group">
                    <label>Contrast</label>
                    <input
                      type="range"
                      min="0"
                      max="200"
                      value={currentState.contrast}
                      onChange={(e) => updateState({ contrast: Number(e.target.value) })}
                      className="slider"
                    />
                    <span className="slider-value">{currentState.contrast}%</span>
                  </div>

                  <div className="slider-group">
                    <label>Saturation</label>
                    <input
                      type="range"
                      min="0"
                      max="200"
                      value={currentState.saturation}
                      onChange={(e) => updateState({ saturation: Number(e.target.value) })}
                      className="slider"
                    />
                    <span className="slider-value">{currentState.saturation}%</span>
                  </div>

                  <div className="slider-group">
                    <label>Hue Shift</label>
                    <input
                      type="range"
                      min="-180"
                      max="180"
                      value={currentState.hue}
                      onChange={(e) => updateState({ hue: Number(e.target.value) })}
                      className="slider"
                    />
                    <span className="slider-value">{currentState.hue}°</span>
                  </div>

                  <div className="slider-group">
                    <label>Zoom</label>
                    <div className="zoom-buttons">
                      <button
                        className="tool-button"
                        onClick={() => handleZoom('out')}
                        title="Zoom out"
                      >
                        −
                      </button>
                      <span className="zoom-value">{Math.round(currentState.scale * 100)}%</span>
                      <button className="tool-button" onClick={() => handleZoom('in')} title="Zoom in">
                        +
                      </button>
                    </div>
                  </div>
                </div>

                <div className="toolbar-section">
                  <h4>Transform</h4>
                  <div className="button-group">
                    <button
                      className="tool-button"
                      onClick={() => handleRotation(-90)}
                      title="Rotate left"
                    >
                      ↺ 90°
                    </button>
                    <button
                      className="tool-button"
                      onClick={() => handleRotation(90)}
                      title="Rotate right"
                    >
                      ↻ 90°
                    </button>
                  </div>
                  <button
                    className="tool-button btn-full"
                    onClick={() => setCropMode(true)}
                    title="Crop image"
                  >
                    ✂️ Crop
                  </button>
                </div>

                <div className="toolbar-section">
                  <h4>Filters</h4>
                  <div className="filter-buttons">
                    <button
                      className={`filter-button ${currentState.filter === 'none' ? 'active' : ''}`}
                      onClick={() => updateState({ filter: 'none' })}
                    >
                      None
                    </button>
                    <button
                      className={`filter-button ${currentState.filter === 'grayscale' ? 'active' : ''}`}
                      onClick={() => updateState({ filter: 'grayscale' })}
                    >
                      B&W
                    </button>
                    <button
                      className={`filter-button ${currentState.filter === 'sepia' ? 'active' : ''}`}
                      onClick={() => updateState({ filter: 'sepia' })}
                    >
                      Sepia
                    </button>
                    <button
                      className={`filter-button ${currentState.filter === 'blur' ? 'active' : ''}`}
                      onClick={() => updateState({ filter: 'blur' })}
                    >
                      Blur
                    </button>
                    <button
                      className={`filter-button ${currentState.filter === 'sharpen' ? 'active' : ''}`}
                      onClick={() => updateState({ filter: 'sharpen' })}
                    >
                      Sharp
                    </button>
                  </div>
                  {currentState.filter === 'blur' && (
                    <div className="slider-group">
                      <label htmlFor="blur-amount">Blur strength</label>
                      <input
                        id="blur-amount"
                        type="range"
                        min="1"
                        max={MAX_BLUR_AMOUNT}
                        value={currentState.blurAmount}
                        onChange={(e) => updateState({ blurAmount: Number(e.target.value) })}
                        className="slider"
                      />
                      <span className="slider-value">{currentState.blurAmount}</span>
                    </div>
                  )}
                </div>

                <div className="toolbar-section">
                  <h4>Lens Flare</h4>
                  <div className="filter-buttons">
                    {FLARE_STYLES.map(({ style, label }) => (
                      <button
                        key={style}
                        className={`filter-button ${currentState.flare.style === style ? 'active' : ''}`}
                        onClick={() => updateFlare({ style })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {currentState.flare.style !== 'none' && (
                    <>
                      <div className="slider-group">
                        <label>Intensity</label>
                        <input
                          type="range"
                          min="0"
                          max="100"
                          value={currentState.flare.intensity}
                          onChange={(e) => updateFlare({ intensity: Number(e.target.value) })}
                          className="slider"
                        />
                        <span className="slider-value">{currentState.flare.intensity}%</span>
                      </div>
                      <p className="flare-hint">Click the photo to place the light source.</p>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="editor-footer">
          <button className="btn btn-secondary" onClick={handleReset}>
            Reset
          </button>
          <div className="footer-spacer" />
          {saveError && <p className="editor-save-error" role="alert">{saveError}</p>}
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={handleSave} disabled={isSaving}>
            {isSaving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>
    </div>
  );
};
