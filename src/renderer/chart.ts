// Tiny canvas line charts: the live trace, and the verdict overlays.

export interface Series {
  values: number[];
  color: string;
  width?: number;
  dashed?: boolean;
}

export interface Band {
  from: number;
  to: number;
  color: string;
  label?: string;
}

function setup(canvas: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function normalise(values: number[]): number[] {
  if (values.length === 0) return values;
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const span = hi - lo || 1;
  return values.map((v) => ((v - lo) / span) * 2 - 1);
}

/** Draw series that share an x axis (index), each scaled to fill the height. */
export function drawSeries(canvas: HTMLCanvasElement, series: Series[], bands: Band[] = []): void {
  const { ctx, w, h } = setup(canvas);
  const pad = 10;
  const n = Math.max(1, ...series.map((s) => s.values.length));
  const x = (i: number) => pad + (i / Math.max(1, n - 1)) * (w - 2 * pad);
  const y = (v: number) => h / 2 - v * (h / 2 - pad);

  for (const b of bands) {
    ctx.fillStyle = b.color;
    ctx.fillRect(x(b.from), 0, x(b.to) - x(b.from), h);
    if (b.label) {
      ctx.fillStyle = 'rgba(230,234,242,0.85)';
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(b.label, x(b.from) + 6, 16);
    }
  }

  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, h / 2);
  ctx.lineTo(w - pad, h / 2);
  ctx.stroke();

  for (const s of series) {
    const vals = normalise(s.values);
    if (vals.length < 2) continue;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width ?? 2;
    ctx.setLineDash(s.dashed ? [6, 5] : []);
    ctx.beginPath();
    vals.forEach((v, i) => (i === 0 ? ctx.moveTo(x(i), y(v)) : ctx.lineTo(x(i), y(v))));
    ctx.stroke();
  }
  ctx.setLineDash([]);
}
