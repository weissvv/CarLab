/**
 * Canvas-рендерер волны осциллографа CarLab:
 *  - Плоские Float32Array буферы координат (0 аллокаций объектов на кадр)
 *  - Кэш линейных градиентов и RGBA-цветов
 *  - Сетка, опорная линия, субпиксельная интерполяция, неоновый маркер
 */

import type { OscChannelDefinition } from '../../core/types';

interface OscColorSet {
  glowTile: string;
  glowModal: string;
  fillTile: string;
  fillModal: string;
  fillZero: string;
  halo: string;
}

interface OscGradCacheEntry {
  ctx: CanvasRenderingContext2D;
  color: string;
  drawH: number;
  grad: CanvasGradient;
}

export interface OscDrawParams {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  isModal: boolean;
  channel: OscChannelDefinition;
  history: readonly number[];
  maxPoints: number;
  isPaused: boolean;
  isAutoScale: boolean;
  lastPointTime: number;
  pointInterval: number;
  displayDecimals: number;
  displayUnit: string;
  convertValue: (ch: OscChannelDefinition, rawVal: number) => number;
}

export function hexToRgba(hex: string, alpha = 1): string {
  let c = typeof hex === 'string' && hex.trim() ? hex.trim().replace('#', '') : '00F5A0';
  if (c.length === 3) {
    c = c
      .split('')
      .map((x) => x + x)
      .join('');
  }
  const num = Number.parseInt(c, 16);
  if (!Number.isFinite(num)) return `rgba(0, 245, 160, ${alpha})`;
  return `rgba(${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}, ${alpha})`;
}

export class OscCanvasRenderer {
  private _tileSize = { w: 0, h: 0 };
  private _modalSize = { w: 0, h: 0 };
  private _pointsX = new Float32Array(256);
  private _pointsY = new Float32Array(256);
  private _colorCache = new Map<string, OscColorSet>();
  private _gradCache: { tile: OscGradCacheEntry | null; modal: OscGradCacheEntry | null } = {
    tile: null,
    modal: null
  };

  resetRole(role: 'tile' | 'modal'): void {
    if (role === 'tile') {
      this._tileSize.w = 0;
      this._tileSize.h = 0;
      this._gradCache.tile = null;
    } else {
      this._modalSize.w = 0;
      this._modalSize.h = 0;
      this._gradCache.modal = null;
    }
  }

  invalidateAll(): void {
    this.resetRole('tile');
    this.resetRole('modal');
  }

  private _getColors(hexColor: string): OscColorSet {
    let cached = this._colorCache.get(hexColor);
    if (!cached) {
      cached = {
        glowTile: hexToRgba(hexColor, 0.24),
        glowModal: hexToRgba(hexColor, 0.28),
        fillTile: hexToRgba(hexColor, 0.26),
        fillModal: hexToRgba(hexColor, 0.35),
        fillZero: hexToRgba(hexColor, 0.0),
        halo: hexToRgba(hexColor, 0.32)
      };
      this._colorCache.set(hexColor, cached);
    }
    return cached;
  }

  private _getCanvasSize(
    canvas: HTMLCanvasElement,
    isModal: boolean
  ): { w: number; h: number } | null {
    const bucket = isModal ? this._modalSize : this._tileSize;
    if (bucket.w > 0 && bucket.h > 0) return bucket;
    const parent = canvas.parentElement;
    if (!parent) return null;
    const w = parent.clientWidth || (isModal ? 340 : 260);
    const h = parent.clientHeight || (isModal ? 220 : 46);
    if (parent.clientWidth > 0 && parent.clientHeight > 0) {
      bucket.w = w;
      bucket.h = h;
      return bucket;
    }
    return { w, h };
  }

  drawWave(p: OscDrawParams): void {
    const { canvas, ctx, isModal, channel: ch, history, maxPoints } = p;
    const size = this._getCanvasSize(canvas, isModal);
    if (!size) return;

    const w = size.w;
    const h = size.h;
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 2, 2);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      if (isModal) this._gradCache.modal = null;
      else this._gradCache.tile = null;
    }

    ctx.save();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(dpr, dpr);

    const colors = this._getColors(ch.color);
    const padTop = isModal ? 16 : 4;
    const padBottom = isModal ? 18 : 4;
    const padLeft = isModal ? 38 : 0;
    const padRight = isModal ? 12 : 8;
    const drawW = Math.max(10, w - padLeft - padRight);
    const drawH = Math.max(10, h - padTop - padBottom);

    const dispDec = p.displayDecimals;
    const dispUnit = p.displayUnit;
    const baseMin = p.convertValue(ch, ch.min);
    const baseMax = p.convertValue(ch, ch.max);
    let yMin = Number.isFinite(baseMin) ? baseMin : ch.min;
    let yMax = Number.isFinite(baseMax) ? baseMax : ch.max;
    const histLen = history.length;

    if (p.isAutoScale && histLen >= 2) {
      let histMin = history[0];
      let histMax = history[0];
      for (let i = 1; i < histLen; i++) {
        const v = history[i];
        if (v < histMin) histMin = v;
        if (v > histMax) histMax = v;
      }
      const delta = histMax - histMin;
      const minSpan = Math.max((yMax - yMin) * 0.05, 10 ** -dispDec * 5);
      if (delta < minSpan) {
        const mid = (histMin + histMax) / 2;
        yMin = mid - minSpan / 2;
        yMax = mid + minSpan / 2;
      } else {
        const margin = delta * 0.16;
        yMin = histMin - margin;
        yMax = histMax + margin;
      }
      if (baseMin >= 0 && yMin < 0) {
        const shift = -yMin;
        yMin = 0;
        yMax += shift;
      }
    }
    if (yMax <= yMin) yMax = yMin + 1.0;

    if (isModal) {
      const gridRows = 4;
      ctx.lineWidth = 1;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.font = '10px -apple-system, BlinkMacSystemFont, "SF Pro Text", monospace';
      for (let r = 0; r <= gridRows; r++) {
        const ratio = r / gridRows;
        const gy = padTop + drawH * (1.0 - ratio);
        const valAtGrid = yMin + ratio * (yMax - yMin);
        ctx.beginPath();
        ctx.strokeStyle =
          r === 0 || r === gridRows ? 'rgba(255, 255, 255, 0.16)' : 'rgba(255, 255, 255, 0.07)';
        ctx.moveTo(padLeft, gy);
        ctx.lineTo(w - padRight, gy);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.fillText(valAtGrid.toFixed(dispDec > 1 ? 2 : dispDec), padLeft - 6, gy);
      }
      const gridCols = 6;
      for (let c = 1; c < gridCols; c++) {
        const gx = padLeft + (drawW / gridCols) * c;
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
        ctx.moveTo(gx, padTop);
        ctx.lineTo(gx, padTop + drawH);
        ctx.stroke();
      }
    }

    const refVal = ch.refLine !== undefined ? p.convertValue(ch, ch.refLine) : undefined;
    if (refVal !== undefined && Number.isFinite(refVal) && refVal >= yMin && refVal <= yMax) {
      const normRef = (refVal - yMin) / (yMax - yMin);
      const yRef = padTop + drawH * (1.0 - normRef);
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1;
      ctx.moveTo(padLeft, yRef);
      ctx.lineTo(w - padRight, yRef);
      ctx.stroke();
      ctx.setLineDash([]);
      if (isModal && histLen >= 2) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.font = '9px -apple-system, sans-serif';
        ctx.textAlign = 'left';
        const refText =
          dispUnit === ch.unit && ch.refLabel
            ? ch.refLabel
            : `${refVal.toFixed(dispDec)}${dispUnit ? ` ${dispUnit}` : ''}`;
        ctx.fillText(refText, padLeft + 6, yRef - 6);
      }
    }

    if (histLen < 2) {
      if (isModal) {
        const msg = 'Ожидание потока данных датчика…';
        const cx = padLeft + drawW / 2;
        const cy = padTop + drawH / 2;
        ctx.font = '11px -apple-system, sans-serif';
        const textW = ctx.measureText(msg).width;
        const pillW = Math.min(drawW - 8, textW + 18);
        const pillH = 24;
        ctx.fillStyle = 'rgba(8, 10, 16, 0.88)';
        ctx.fillRect(cx - pillW / 2, cy - pillH / 2, pillW, pillH);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(msg, cx, cy, drawW - 16);
        ctx.textBaseline = 'alphabetic';
      }
      ctx.restore();
      return;
    }

    const stepX = drawW / (maxPoints - 1);
    let subpixelShift = 0;
    if (!p.isPaused && p.lastPointTime > 0) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsed = now - p.lastPointTime;
      const interval = p.pointInterval || 120;
      subpixelShift = Math.min(1.0, elapsed / interval) * stepX;
    }

    if (this._pointsX.length < histLen) {
      this._pointsX = new Float32Array(histLen + 64);
      this._pointsY = new Float32Array(histLen + 64);
    }
    const ptsX = this._pointsX;
    const ptsY = this._pointsY;
    const startOffset = padLeft + (maxPoints - histLen) * stepX - subpixelShift;
    const invSpan = 1.0 / (yMax - yMin);

    for (let i = 0; i < histLen; i++) {
      const v = history[i];
      let norm = (v - yMin) * invSpan;
      if (norm < 0) norm = 0;
      else if (norm > 1) norm = 1;
      ptsX[i] = startOffset + i * stepX;
      ptsY[i] = padTop + drawH * (1.0 - norm);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop - 2, drawW, drawH + 4);
    ctx.clip();

    ctx.beginPath();
    ctx.moveTo(ptsX[0], ptsY[0]);
    for (let i = 1; i < histLen; i++) {
      const prevX = ptsX[i - 1];
      const prevY = ptsY[i - 1];
      ctx.quadraticCurveTo(prevX, prevY, (prevX + ptsX[i]) * 0.5, (prevY + ptsY[i]) * 0.5);
    }
    const lastX = ptsX[histLen - 1];
    const lastY = ptsY[histLen - 1];
    ctx.lineTo(lastX, lastY);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isModal ? colors.glowModal : colors.glowTile;
    ctx.lineWidth = isModal ? 6.5 : 5.0;
    ctx.stroke();

    ctx.strokeStyle = ch.color;
    ctx.lineWidth = isModal ? 2.5 : 2.2;
    ctx.stroke();

    const gradSlot = isModal ? 'modal' : 'tile';
    let gradEntry = this._gradCache[gradSlot];
    if (
      !gradEntry ||
      gradEntry.ctx !== ctx ||
      gradEntry.color !== ch.color ||
      gradEntry.drawH !== drawH
    ) {
      const g = ctx.createLinearGradient(0, padTop, 0, padTop + drawH);
      g.addColorStop(0, isModal ? colors.fillModal : colors.fillTile);
      g.addColorStop(1, colors.fillZero);
      gradEntry = { ctx, color: ch.color, drawH, grad: g };
      this._gradCache[gradSlot] = gradEntry;
    }
    ctx.lineTo(lastX, padTop + drawH);
    ctx.lineTo(ptsX[0], padTop + drawH);
    ctx.closePath();
    ctx.fillStyle = gradEntry.grad;
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(lastX, lastY, isModal ? 8.5 : 6.5, 0, Math.PI * 2);
    ctx.fillStyle = colors.halo;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(lastX, lastY, isModal ? 4.2 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();

    if (isModal && p.isPaused) {
      ctx.fillStyle = 'rgba(255, 69, 58, 0.85)';
      ctx.font = 'bold 11px -apple-system, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText('ПАУЗА · ЗАМОРОЗКА', w - padRight - 8, padTop + 14);
    }

    ctx.restore();
  }
}
