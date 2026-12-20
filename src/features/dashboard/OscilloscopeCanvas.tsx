/**
 * Тонкая Preact-обёртка вокруг Canvas-движка осциллографа (`OscilloscopeEngine`).
 * Сохраняет плоские Float32Array буферы, кэш градиентов и адаптивные 20/60 FPS.
 */

import { useEffect, useRef } from 'preact/hooks';
import { type OscilloscopeEngine, oscEngine } from './osc-engine';

export interface OscilloscopeCanvasProps {
  variant: 'tile' | 'modal';
  id: string;
  className: string;
  engine?: OscilloscopeEngine;
  onClick?: () => void;
}

export function OscilloscopeCanvas({
  variant,
  id,
  className,
  engine = oscEngine,
  onClick
}: OscilloscopeCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    engine.attachCanvas(variant, el);

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const onResize = (): void => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        engine.invalidateLayoutCache();
        engine.drawOscilloscope();
      }, 120);
    };

    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function' && el.parentElement) {
      ro = new ResizeObserver(() => {
        engine.invalidateLayoutCache();
        engine.drawOscilloscope();
      });
      ro.observe(el.parentElement);
    }

    return () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
      ro?.disconnect();
      engine.attachCanvas(variant, null);
    };
  }, [engine, variant]);

  return <canvas ref={canvasRef} id={id} class={className} onClick={onClick} />;
}
