import { useCallback, useEffect, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../../lib/ipc';

interface InpaintCanvasProps {
  imagePath?: string | null;
  onMaskChange: (maskDataUrl: string | null) => void;
  width?: number;
  height?: number;
}

function resolveImageSrc(path?: string | null): string | null {
  if (!path) return null;
  if (path.startsWith('data:') || path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  if (isTauriRuntime()) {
    try {
      return convertFileSrc(path);
    } catch {
      return path;
    }
  }
  return path;
}

export function InpaintCanvas({
  imagePath,
  onMaskChange,
  width = 512,
  height = 512,
}: InpaintCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const [tool, setTool] = useState<'brush' | 'erase'>('brush');
  const [brushSize, setBrushSize] = useState(32);
  const [hasMask, setHasMask] = useState(false);

  const imageSrc = resolveImageSrc(imagePath);

  const emitMask = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      // ComfyUI LoadImage MASK treats alpha=0 as masked (inpaint) and alpha=255 as preserved.
      // Fill an offscreen canvas opaque black, then punch transparent holes where the user painted.
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = canvas.width;
      exportCanvas.height = canvas.height;
      const exportCtx = exportCanvas.getContext('2d');
      if (!exportCtx) {
        onMaskChange(canvas.toDataURL('image/png'));
        return;
      }
      exportCtx.fillStyle = '#000000';
      exportCtx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
      exportCtx.globalCompositeOperation = 'destination-out';
      exportCtx.drawImage(canvas, 0, 0);
      const dataUrl = exportCanvas.toDataURL('image/png');
      onMaskChange(dataUrl);
    } catch {
      // Ignore canvas export errors in headless/test environments.
    }
  }, [onMaskChange]);

  const drawPoint = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const x = ((clientX - rect.left) / rect.width) * canvas.width;
      const y = ((clientY - rect.top) / rect.height) * canvas.height;

      ctx.save();
      if (tool === 'erase') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0, 0, 0, 1)';
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      }
      ctx.beginPath();
      ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      setHasMask(true);
    },
    [brushSize, tool],
  );

  const handleClearMask = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    setHasMask(false);
    onMaskChange(null);
  };

  const handleInvertMask = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3];
      if (alpha > 20) {
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 0;
      } else {
        data[i] = 255;
        data[i + 1] = 255;
        data[i + 2] = 255;
        data[i + 3] = 216;
      }
    }
    ctx.putImageData(imgData, 0, 0);
    setHasMask(true);
    emitMask();
  };

  useEffect(() => {
    const handlePointerUp = () => {
      if (drawingRef.current) {
        drawingRef.current = false;
        emitMask();
      }
    };
    window.addEventListener('pointerup', handlePointerUp);
    return () => window.removeEventListener('pointerup', handlePointerUp);
  }, [emitMask]);

  return (
    <div
      data-testid="inpaint-canvas"
      className="flex h-full w-full flex-col gap-3"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-xs"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-1.5" role="group" aria-label="Mask drawing tools">
          <button
            type="button"
            aria-pressed={tool === 'brush'}
            onClick={() => setTool('brush')}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor: tool === 'brush' ? 'var(--accent)' : 'var(--bg-canvas)',
              borderColor: tool === 'brush' ? 'var(--accent)' : 'var(--border-subtle)',
              color: tool === 'brush' ? 'var(--accent-fg)' : 'var(--text-primary)',
            }}
          >
            Brush
          </button>
          <button
            type="button"
            aria-pressed={tool === 'erase'}
            onClick={() => setTool('erase')}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor: tool === 'erase' ? 'var(--accent)' : 'var(--bg-canvas)',
              borderColor: tool === 'erase' ? 'var(--accent)' : 'var(--border-subtle)',
              color: tool === 'erase' ? 'var(--accent-fg)' : 'var(--text-primary)',
            }}
          >
            Erase
          </button>
        </div>

        <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--text-secondary)' }}>
          <span>Brush Size</span>
          <input
            type="range"
            min={8}
            max={96}
            step={2}
            value={brushSize}
            aria-label="Inpaint brush size"
            onChange={(e) => setBrushSize(Number(e.target.value))}
            className="w-24 accent-[var(--accent)]"
          />
          <span className="font-mono-telemetry w-9 text-right text-[11px]">{brushSize}px</span>
        </label>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleInvertMask}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Invert Mask
          </button>
          <button
            type="button"
            onClick={handleClearMask}
            className="rounded-[var(--radius-sm)] border px-2.5 py-1 text-xs font-medium transition-colors"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            Clear Mask
          </button>
        </div>
      </div>

      <div
        className="relative flex min-h-[280px] flex-1 items-center justify-center overflow-hidden rounded-[var(--radius-md)] border p-3"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div
          className="relative max-h-full max-w-full overflow-hidden rounded-[var(--radius-sm)] border"
          style={{
            borderColor: 'var(--border-strong)',
            backgroundColor: 'var(--bg-canvas)',
            aspectRatio: `${width} / ${height}`,
            width: 'min(100%, 480px)',
          }}
        >
          {imageSrc ? (
            <img
              src={imageSrc}
              alt="Inpaint source"
              className="pointer-events-none h-full w-full object-contain select-none"
            />
          ) : (
            <div
              className="flex h-full w-full flex-col items-center justify-center p-6 text-center text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              <p className="font-medium" style={{ color: 'var(--text-secondary)' }}>
                Inpaint Mask Canvas
              </p>
              <p className="mt-1">
                Select a generated image from the filmstrip or enter a source image path, then paint
                the region to regenerate.
              </p>
            </div>
          )}

          <canvas
            ref={canvasRef}
            width={width}
            height={height}
            aria-label="Inpaint mask drawing surface"
            onPointerDown={(e) => {
              drawingRef.current = true;
              drawPoint(e.clientX, e.clientY);
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current) return;
              drawPoint(e.clientX, e.clientY);
            }}
            className="absolute inset-0 h-full w-full cursor-crosshair touch-none"
            style={{ opacity: 0.65 }}
          />
        </div>
      </div>

      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
        {hasMask
          ? 'Mask painted. Painted white regions will be regenerated using your prompt.'
          : 'Paint over the area you want to replace, or leave blank to use the image alpha mask.'}
      </p>
    </div>
  );
}
