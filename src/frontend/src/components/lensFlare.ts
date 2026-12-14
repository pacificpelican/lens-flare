export type LensFlareStyle = 'none' | 'classic' | 'anamorphic' | 'starburst';

export interface LensFlareSettings {
  style: LensFlareStyle;
  /** Light source position as a fraction (0–1) of the canvas width and height. */
  x: number;
  y: number;
  /** 0–100 */
  intensity: number;
}

export const DEFAULT_LENS_FLARE: LensFlareSettings = { style: 'none', x: 0.25, y: 0.2, intensity: 70 };

type Rgb = [number, number, number];

const rgba = ([r, g, b]: Rgb, alpha: number) => `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: Rgb, alpha: number) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, rgba([255, 255, 255], alpha));
  gradient.addColorStop(0.15, rgba(color, alpha * 0.8));
  gradient.addColorStop(0.45, rgba(color, alpha * 0.25));
  gradient.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: Rgb, alpha: number) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, rgba(color, alpha * 0.35));
  gradient.addColorStop(0.8, rgba(color, alpha * 0.6));
  gradient.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: Rgb, alpha: number) {
  const gradient = ctx.createRadialGradient(x, y, radius * 0.85, x, y, radius);
  gradient.addColorStop(0, rgba(color, 0));
  gradient.addColorStop(0.6, rgba(color, alpha));
  gradient.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

/** Reflections ("ghosts") along the line from the light source through the image centre. */
function ghosts(ctx: CanvasRenderingContext2D, sx: number, sy: number, width: number, height: number, size: number, alpha: number) {
  const cx = width / 2;
  const cy = height / 2;
  const at = (t: number): [number, number] => [sx + (cx - sx) * t, sy + (cy - sy) * t];
  const elements: Array<[number, number, Rgb, number]> = [
    [0.45, 0.025, [255, 210, 120], 0.5],
    [0.7, 0.05, [120, 200, 255], 0.35],
    [1.15, 0.018, [255, 140, 90], 0.6],
    [1.35, 0.07, [140, 255, 170], 0.25],
    [1.6, 0.035, [200, 140, 255], 0.4],
    [1.9, 0.1, [255, 180, 120], 0.2],
  ];
  for (const [t, radius, color, strength] of elements) {
    const [x, y] = at(t);
    disc(ctx, x, y, size * radius, color, alpha * strength);
  }
  const [hx, hy] = at(1.25);
  ring(ctx, hx, hy, size * 0.2, [160, 220, 255], alpha * 0.18);
}

/**
 * Draws a lens flare on top of what is already on the canvas. The light is added with
 * the "screen" blend mode, so it only brightens the photo, like a real flare.
 */
export function drawLensFlare(ctx: CanvasRenderingContext2D, width: number, height: number, flare: LensFlareSettings) {
  if (flare.style === 'none' || flare.intensity <= 0 || width <= 0 || height <= 0) return;

  const alpha = Math.min(1, flare.intensity / 100);
  const size = Math.hypot(width, height);
  const x = flare.x * width;
  const y = flare.y * height;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'screen';

  if (flare.style === 'classic') {
    glow(ctx, x, y, size * 0.3, [255, 190, 110], alpha * 0.9);
    glow(ctx, x, y, size * 0.06, [255, 245, 220], alpha);
    ghosts(ctx, x, y, width, height, size, alpha);
  } else if (flare.style === 'anamorphic') {
    glow(ctx, x, y, size * 0.2, [120, 170, 255], alpha * 0.7);
    glow(ctx, x, y, size * 0.05, [220, 235, 255], alpha);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, 0.015);
    glow(ctx, 0, 0, width * 0.9, [90, 150, 255], alpha);
    ctx.restore();
    ghosts(ctx, x, y, width, height, size, alpha * 0.5);
  } else if (flare.style === 'starburst') {
    glow(ctx, x, y, size * 0.18, [255, 230, 190], alpha * 0.8);
    const rays = 14;
    ctx.lineCap = 'round';
    for (let i = 0; i < rays; i++) {
      const angle = (i / rays) * Math.PI * 2 + 0.2;
      const length = size * (i % 2 === 0 ? 0.28 : 0.14);
      const endX = x + Math.cos(angle) * length;
      const endY = y + Math.sin(angle) * length;
      const gradient = ctx.createLinearGradient(x, y, endX, endY);
      gradient.addColorStop(0, rgba([255, 255, 255], alpha * 0.9));
      gradient.addColorStop(1, rgba([255, 220, 170], 0));
      ctx.strokeStyle = gradient;
      ctx.lineWidth = Math.max(1, size * 0.003);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(endX, endY);
      ctx.stroke();
    }
    glow(ctx, x, y, size * 0.04, [255, 250, 235], alpha);
  }

  ctx.restore();
}
