import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Circle,
  Download,
  Eraser,
  Grid3X3,
  Highlighter,
  Minus,
  PenTool,
  Redo2,
  Square,
  Trash2,
  Type as TypeIcon,
  Undo2,
  X,
} from 'lucide-react';

export type WhiteboardTool =
  | 'pen'
  | 'highlighter'
  | 'eraser'
  | 'line'
  | 'rect'
  | 'circle'
  | 'text';

export type BoardBackground = 'blank' | 'ruled' | 'grid' | 'dark';

interface StudentWhiteboardProps {
  valueDataUrl?: string;
  onChangeDataUrl?: (dataUrl: string) => void;
  title?: string;
  subtitle?: string;
  compact?: boolean;
  onClose?: () => void;
}

const COLOR_SWATCHES = [
  { label: 'Ink Black', hex: '#0F172A' },
  { label: 'Cobalt Blue', hex: '#1D4ED8' },
  { label: 'Crimson Red', hex: '#DC2626' },
  { label: 'Emerald Green', hex: '#059669' },
  { label: 'Amber Gold', hex: '#D97706' },
  { label: 'Violet', hex: '#7C3AED' },
  { label: 'Chalk White', hex: '#F8FAFC' },
];

const SIZE_PRESETS = [
  { label: 'Fine', size: 2 },
  { label: 'Medium', size: 4 },
  { label: 'Bold', size: 8 },
  { label: 'Marker', size: 14 },
];

interface Point {
  x: number;
  y: number;
}

export const StudentWhiteboard: React.FC<StudentWhiteboardProps> = ({
  valueDataUrl = '',
  onChangeDataUrl,
  title = 'Interactive Whiteboard & Scratchpad',
  subtitle = 'Sketch rough work, annotate formulas, or draw diagrams. Drawings stay saved per question during your session.',
  compact = false,
  onClose,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [tool, setTool] = useState<WhiteboardTool>('pen');
  const [color, setColor] = useState<string>('#0F172A');
  const [strokeSize, setStrokeSize] = useState<number>(4);
  const [background, setBackground] = useState<BoardBackground>('grid');
  const [historyIndex, setHistoryIndex] = useState<number>(-1);
  const [historyLength, setHistoryLength] = useState<number>(0);

  // Text annotation overlay state
  const [textOverlay, setTextOverlay] = useState<{
    x: number;
    y: number;
    value: string;
  } | null>(null);

  // Drawing mutable refs to avoid unnecessary React re-renders on pointer move
  const isDrawingRef = useRef(false);
  const startPointRef = useRef<Point>({ x: 0, y: 0 });
  const lastPointRef = useRef<Point>({ x: 0, y: 0 });
  const preShapeSnapshotRef = useRef<ImageData | null>(null);
  const historyStackRef = useRef<string[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const lastLoadedExternalRef = useRef<string>('__UNINITIALIZED__');
  const dprRef = useRef<number>(1);

  const getLogicalSize = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return { width: 800, height: compact ? 340 : 480 };
    const dpr = dprRef.current || 1;
    return {
      width: canvas.width / dpr,
      height: canvas.height / dpr,
    };
  }, [compact]);

  const drawDataUrlToCanvas = useCallback((dataUrl: string) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { width, height } = getLogicalSize();
    ctx.save();
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.restore();

    if (!dataUrl) return;

    const img = new Image();
    img.onload = () => {
      const activeCanvas = canvasRef.current;
      if (!activeCanvas) return;
      const activeCtx = activeCanvas.getContext('2d');
      if (!activeCtx) return;
      const size = getLogicalSize();
      activeCtx.save();
      activeCtx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
      activeCtx.clearRect(0, 0, size.width, size.height);
      activeCtx.drawImage(img, 0, 0, size.width, size.height);
      activeCtx.restore();
    };
    img.src = dataUrl;
  }, [getLogicalSize]);

  const emitCanvasSnapshot = useCallback(
    (pushToHistory: boolean) => {
      const canvas = canvasRef.current;
      if (!canvas) return '';
      const dataUrl = canvas.toDataURL('image/png');
      if (pushToHistory) {
        const nextStack = historyStackRef.current.slice(0, historyIdxRef.current + 1);
        nextStack.push(dataUrl);
        if (nextStack.length > 25) {
          nextStack.shift();
        }
        historyStackRef.current = nextStack;
        historyIdxRef.current = nextStack.length - 1;
        setHistoryIndex(historyIdxRef.current);
        setHistoryLength(nextStack.length);
      }
      lastLoadedExternalRef.current = dataUrl;
      if (onChangeDataUrl) {
        onChangeDataUrl(dataUrl);
      }
      return dataUrl;
    },
    [onChangeDataUrl]
  );

  // Ensure crisp HiDPI sizing and preserve drawing when container resizes
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const resizeCanvas = () => {
      const rect = container.getBoundingClientRect();
      const targetWidth = Math.max(280, Math.floor(rect.width));
      const targetHeight = compact ? 340 : 480;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      dprRef.current = dpr;

      const currentUrl =
        canvas.width > 0 && canvas.height > 0 ? canvas.toDataURL('image/png') : valueDataUrl;

      if (
        canvas.width === Math.floor(targetWidth * dpr) &&
        canvas.height === Math.floor(targetHeight * dpr)
      ) {
        return;
      }

      canvas.width = Math.floor(targetWidth * dpr);
      canvas.height = Math.floor(targetHeight * dpr);
      canvas.style.width = `${targetWidth}px`;
      canvas.style.height = `${targetHeight}px`;

      if (currentUrl) {
        drawDataUrlToCanvas(currentUrl);
      }
    };

    resizeCanvas();
    const observer = new ResizeObserver(resizeCanvas);
    observer.observe(container);
    return () => observer.disconnect();
  }, [compact, drawDataUrlToCanvas, valueDataUrl]);

  // Sync external per-question dataUrl when user navigates across questions
  useEffect(() => {
    if (valueDataUrl === lastLoadedExternalRef.current) return;
    lastLoadedExternalRef.current = valueDataUrl;
    drawDataUrlToCanvas(valueDataUrl);
    historyStackRef.current = [valueDataUrl || ''];
    historyIdxRef.current = 0;
    setHistoryIndex(0);
    setHistoryLength(1);
    setTextOverlay(null);
  }, [drawDataUrlToCanvas, valueDataUrl]);

  const handleBackgroundSwitch = (nextBg: BoardBackground) => {
    if (nextBg === 'dark' && color.toUpperCase() === '#0F172A') {
      setColor('#F8FAFC');
    } else if (nextBg !== 'dark' && color.toUpperCase() === '#F8FAFC') {
      setColor('#0F172A');
    }
    setBackground(nextBg);
  };

  const getPointerPos = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const commitTextOverlay = () => {
    if (!textOverlay || !textOverlay.value.trim()) {
      setTextOverlay(null);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      setTextOverlay(null);
      return;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = color;
    const fontSize = Math.max(14, Math.min(34, strokeSize * 2 + 10));
    ctx.font = `600 ${fontSize}px Inter, system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    const lines = textOverlay.value.split('\n');
    lines.forEach((line, idx) => {
      ctx.fillText(line, textOverlay.x, textOverlay.y + idx * (fontSize + 4));
    });
    ctx.restore();

    setTextOverlay(null);
    emitCanvasSnapshot(true);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const pos = getPointerPos(e);

    if (tool === 'text') {
      if (textOverlay && textOverlay.value.trim()) {
        commitTextOverlay();
      }
      setTextOverlay({ x: pos.x, y: pos.y, value: '' });
      return;
    }

    if (textOverlay) {
      commitTextOverlay();
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    startPointRef.current = pos;
    lastPointRef.current = pos;

    if (tool === 'line' || tool === 'rect' || tool === 'circle') {
      preShapeSnapshotRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return;
    }

    ctx.save();
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = Math.max(10, strokeSize * 3);
    } else if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.32;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(12, strokeSize * 3.2);
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeSize;
    }

    ctx.beginPath();
    ctx.moveTo(pos.x, pos.y);
    ctx.lineTo(pos.x + 0.01, pos.y + 0.01);
    ctx.stroke();
    ctx.restore();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pos = getPointerPos(e);

    if (tool === 'line' || tool === 'rect' || tool === 'circle') {
      if (preShapeSnapshotRef.current) {
        ctx.putImageData(preShapeSnapshotRef.current, 0, 0);
      }
      ctx.save();
      ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeSize;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const sx = startPointRef.current.x;
      const sy = startPointRef.current.y;
      ctx.beginPath();
      if (tool === 'line') {
        ctx.moveTo(sx, sy);
        ctx.lineTo(pos.x, pos.y);
      } else if (tool === 'rect') {
        ctx.rect(sx, sy, pos.x - sx, pos.y - sy);
      } else if (tool === 'circle') {
        const rx = Math.abs(pos.x - sx) / 2;
        const ry = Math.abs(pos.y - sy) / 2;
        const cx = (sx + pos.x) / 2;
        const cy = (sy + pos.y) / 2;
        ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.restore();
      return;
    }

    const last = lastPointRef.current;
    const midX = (last.x + pos.x) / 2;
    const midY = (last.y + pos.y) / 2;

    ctx.save();
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = Math.max(10, strokeSize * 3);
    } else if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 0.32;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(12, strokeSize * 3.2);
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = strokeSize;
    }

    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.quadraticCurveTo(last.x, last.y, midX, midY);
    ctx.lineTo(pos.x, pos.y);
    ctx.stroke();
    ctx.restore();

    lastPointRef.current = pos;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    preShapeSnapshotRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture was already released
    }
    emitCanvasSnapshot(true);
  };

  const handleUndo = () => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    const targetUrl = historyStackRef.current[historyIdxRef.current] || '';
    drawDataUrlToCanvas(targetUrl);
    lastLoadedExternalRef.current = targetUrl;
    setHistoryIndex(historyIdxRef.current);
    if (onChangeDataUrl) onChangeDataUrl(targetUrl);
  };

  const handleRedo = () => {
    if (historyIdxRef.current >= historyStackRef.current.length - 1) return;
    historyIdxRef.current += 1;
    const targetUrl = historyStackRef.current[historyIdxRef.current] || '';
    drawDataUrlToCanvas(targetUrl);
    lastLoadedExternalRef.current = targetUrl;
    setHistoryIndex(historyIdxRef.current);
    if (onChangeDataUrl) onChangeDataUrl(targetUrl);
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = getLogicalSize();
    ctx.save();
    ctx.setTransform(dprRef.current, 0, 0, dprRef.current, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.restore();
    setTextOverlay(null);
    emitCanvasSnapshot(true);
  };

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { width, height } = getLogicalSize();
    const out = document.createElement('canvas');
    out.width = Math.floor(width);
    out.height = Math.floor(height);
    const octx = out.getContext('2d');
    if (!octx) return;

    // Composite paper style behind ink
    octx.fillStyle = background === 'dark' ? '#0F172A' : '#FFFFFF';
    octx.fillRect(0, 0, out.width, out.height);

    if (background === 'grid') {
      octx.strokeStyle = '#E2E8F0';
      octx.lineWidth = 1;
      for (let x = 0; x <= out.width; x += 24) {
        octx.beginPath();
        octx.moveTo(x, 0);
        octx.lineTo(x, out.height);
        octx.stroke();
      }
      for (let y = 0; y <= out.height; y += 24) {
        octx.beginPath();
        octx.moveTo(0, y);
        octx.lineTo(out.width, y);
        octx.stroke();
      }
    } else if (background === 'ruled') {
      octx.strokeStyle = '#CBD5E1';
      octx.lineWidth = 1;
      for (let y = 32; y <= out.height; y += 32) {
        octx.beginPath();
        octx.moveTo(0, y);
        octx.lineTo(out.width, y);
        octx.stroke();
      }
    }

    octx.drawImage(canvas, 0, 0, out.width, out.height);
    const url = out.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = `whiteboard-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const getPaperSurfaceClass = (): string => {
    if (background === 'dark') {
      return 'bg-slate-900';
    }
    if (background === 'grid') {
      return 'bg-white [background-image:linear-gradient(to_right,#e2e8f0_1px,transparent_1px),linear-gradient(to_bottom,#e2e8f0_1px,transparent_1px)] [background-size:24px_24px]';
    }
    if (background === 'ruled') {
      return 'bg-white [background-image:linear-gradient(to_bottom,transparent_31px,#cbd5e1_32px)] [background-size:100%_32px]';
    }
    return 'bg-white';
  };

  const toolButtons: Array<{ id: WhiteboardTool; label: string; icon: React.ReactNode }> = [
    { id: 'pen', label: 'Pencil / Pen', icon: <PenTool className="w-3.5 h-3.5" /> },
    { id: 'highlighter', label: 'Highlighter', icon: <Highlighter className="w-3.5 h-3.5" /> },
    { id: 'eraser', label: 'Eraser', icon: <Eraser className="w-3.5 h-3.5" /> },
    { id: 'line', label: 'Line', icon: <Minus className="w-3.5 h-3.5" /> },
    { id: 'rect', label: 'Rectangle', icon: <Square className="w-3.5 h-3.5" /> },
    { id: 'circle', label: 'Circle', icon: <Circle className="w-3.5 h-3.5" /> },
    { id: 'text', label: 'Text Note', icon: <TypeIcon className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
          <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadPng}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Save PNG
          </button>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close whiteboard"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
            >
              <X className="w-3.5 h-3.5" />
              Hide
            </button>
          )}
        </div>
      </div>

      {/* Toolbar */}
      <div className="px-4 py-2.5 border-b border-slate-200 bg-white flex flex-wrap items-center gap-3">
        {/* Drawing Tools */}
        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg">
          {toolButtons.map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setTool(btn.id)}
              title={btn.label}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                tool === btn.id
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {btn.icon}
              <span className="hidden sm:inline">{btn.label}</span>
            </button>
          ))}
        </div>

        {/* Pencil Color Swatches */}
        <div className="flex items-center gap-1.5 pl-1 border-l border-slate-200">
          <span className="text-[11px] font-medium text-slate-500 mr-0.5">Color:</span>
          {COLOR_SWATCHES.map((swatch) => (
            <button
              key={swatch.hex}
              type="button"
              onClick={() => {
                setColor(swatch.hex);
                if (tool === 'eraser') setTool('pen');
              }}
              title={swatch.label}
              aria-label={swatch.label}
              className={`w-5 h-5 rounded-full border transition-transform shrink-0 ${
                color.toUpperCase() === swatch.hex
                  ? 'ring-2 ring-blue-600 ring-offset-1 scale-110 border-slate-400'
                  : 'border-slate-300 hover:scale-105'
              }`}
              style={{ backgroundColor: swatch.hex }}
            />
          ))}
          <label className="inline-flex items-center cursor-pointer ml-1" title="Custom color">
            <input
              type="color"
              value={color}
              onChange={(e) => {
                setColor(e.target.value);
                if (tool === 'eraser') setTool('pen');
              }}
              aria-label="Custom pencil color"
              className="w-6 h-6 p-0 border border-slate-200 rounded cursor-pointer bg-transparent"
            />
          </label>
        </div>

        {/* Pencil Size */}
        <div className="flex items-center gap-2 pl-2 border-l border-slate-200">
          <span className="text-[11px] font-medium text-slate-500">Size:</span>
          <div className="flex items-center gap-1">
            {SIZE_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setStrokeSize(preset.size)}
                className={`px-2 py-1 text-[11px] font-medium rounded border whitespace-nowrap shrink-0 ${
                  strokeSize === preset.size
                    ? 'border-blue-600 bg-blue-50 text-blue-700'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                {preset.size}px
              </button>
            ))}
          </div>
          <input
            type="range"
            min={1}
            max={24}
            value={strokeSize}
            onChange={(e) => setStrokeSize(Number(e.target.value))}
            aria-label="Pencil stroke size"
            className="w-16 accent-blue-700 cursor-pointer"
          />
          <span
            className="inline-block rounded-full border border-slate-300 shrink-0"
            style={{
              width: `${Math.max(6, Math.min(20, strokeSize + 2))}px`,
              height: `${Math.max(6, Math.min(20, strokeSize + 2))}px`,
              backgroundColor: tool === 'eraser' ? '#e2e8f0' : color,
            }}
          />
        </div>

        {/* Paper Style & Actions */}
        <div className="flex flex-wrap items-center gap-1.5 ml-auto">
          <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg text-[11px]">
            {(
              [
                { id: 'blank', label: 'Blank' },
                { id: 'ruled', label: 'Ruled' },
                { id: 'grid', label: 'Grid' },
                { id: 'dark', label: 'Chalk' },
              ] as Array<{ id: BoardBackground; label: string }>
            ).map((bg) => (
              <button
                key={bg.id}
                type="button"
                onClick={() => handleBackgroundSwitch(bg.id)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md font-medium whitespace-nowrap shrink-0 ${
                  background === bg.id
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {bg.id === 'grid' && <Grid3X3 className="w-3 h-3" />}
                {bg.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleUndo}
            disabled={historyIndex <= 0}
            title="Undo"
            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={historyIndex >= historyLength - 1}
            title="Redo"
            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium border border-red-200 text-red-700 hover:bg-red-50 rounded-lg whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Canvas Drawing Area */}
      <div
        ref={containerRef}
        className={`relative w-full overflow-hidden select-none ${getPaperSurfaceClass()}`}
        style={{ height: compact ? '340px' : '480px' }}
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`block w-full h-full touch-none ${
            tool === 'text'
              ? 'cursor-text'
              : tool === 'eraser'
                ? 'cursor-cell'
                : 'cursor-crosshair'
          }`}
        />

        {textOverlay && (
          <div
            className="absolute z-20 flex items-start gap-1.5 bg-white/95 border border-blue-500 rounded-lg p-1.5 shadow-sm"
            style={{
              left: `${Math.max(8, Math.min(textOverlay.x, 560))}px`,
              top: `${Math.max(8, textOverlay.y)}px`,
            }}
          >
            <textarea
              autoFocus
              rows={2}
              value={textOverlay.value}
              onChange={(e) =>
                setTextOverlay((prev) => (prev ? { ...prev, value: e.target.value } : null))
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  commitTextOverlay();
                } else if (e.key === 'Escape') {
                  setTextOverlay(null);
                }
              }}
              placeholder="Type note & press Enter..."
              className="text-xs text-slate-900 px-2 py-1 border border-slate-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-600 min-w-[180px]"
            />
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={commitTextOverlay}
                className="px-2 py-1 text-[11px] font-semibold bg-blue-700 text-white rounded hover:bg-blue-800 whitespace-nowrap"
              >
                Place
              </button>
              <button
                type="button"
                onClick={() => setTextOverlay(null)}
                className="px-2 py-1 text-[11px] font-medium bg-slate-100 text-slate-600 rounded hover:bg-slate-200 whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
