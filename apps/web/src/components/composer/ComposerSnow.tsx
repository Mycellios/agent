import { useEffect, useRef, useState } from "react";

/** Winter holidays: December 1 through Epiphany (January 6), in the viewer's local time. */
export function isSnowSeason(date = new Date()): boolean {
  const month = date.getMonth();
  return month === 11 || (month === 0 && date.getDate() <= 6);
}

type Flake = { x: number; y: number; r: number; speed: number; phase: number; sway: number };
type Size = { width: number; height: number; radius: number };

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function readVar(element: Element, name: string, fallback: string): string {
  return getComputedStyle(element).getPropertyValue(name).trim() || fallback;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Snow bank resting on the composer's rounded top edge, in CSS pixels of the bar's border box.
 * Walks the top contour (left arc, straight edge, right arc) and offsets it along the normal.
 */
function snowBank({ width, radius }: Size): { body: string; core: string; rim: string } {
  const random = seeded(7);
  const r = Math.max(1, Math.min(radius, width / 2));
  const arc = r * (Math.PI / 2 - 0.45);
  const straight = Math.max(0, width - 2 * r);
  const length = arc * 2 + straight;
  const bumps: { at: number; width: number; height: number }[] = [];
  for (let at = 0; at < length; at += 10 + random() * 26) bumps.push({ at, width: 8 + random() * 22, height: random() * 3.2 });
  const taper = (s: number) => smoothstep(0, 34, s) * smoothstep(0, 34, length - s);
  const lift = (s: number) => {
    let value = 2.4;
    for (const bump of bumps) {
      const d = (s - bump.at) / bump.width;
      if (Math.abs(d) < 1) value += bump.height * (1 - d * d) * (1 - d * d);
    }
    return value * taper(s);
  };
  const point = (s: number): { x: number; y: number; nx: number; ny: number } => {
    if (s < arc) {
      const angle = Math.PI + 0.45 + s / r;
      return { x: r + Math.cos(angle) * r, y: r + Math.sin(angle) * r, nx: Math.cos(angle), ny: Math.sin(angle) };
    }
    if (s < arc + straight) return { x: r + (s - arc), y: 0, nx: 0, ny: -1 };
    const angle = (3 * Math.PI) / 2 + (s - arc - straight) / r;
    return { x: width - r + Math.cos(angle) * r, y: r + Math.sin(angle) * r, nx: Math.cos(angle), ny: Math.sin(angle) };
  };
  const steps = Math.max(24, Math.round(length / 3));
  const outer: string[] = [];
  const middle: string[] = [];
  const inner: string[] = [];
  const at = (x: number, y: number) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  for (let index = 0; index <= steps; index += 1) {
    const s = (index / steps) * length;
    const p = point(s);
    const out = lift(s);
    const core = Math.max(0, out - 1.4);
    const under = 3 * taper(s);
    outer.push(at(p.x + p.nx * out, p.y + p.ny * out));
    middle.push(at(p.x + p.nx * core, p.y + p.ny * core));
    inner.unshift(at(p.x - p.nx * under, p.y - p.ny * under));
  }
  return {
    body: `M${outer.join("L")}L${inner.join("L")}Z`,
    core: `M${middle.join("L")}L${inner.join("L")}Z`,
    rim: `M${outer.join("L")}`,
  };
}

/** Frost on glass: a haze, fine speckles and hairline crystals growing in from the edges. */
function paintFrost(canvas: HTMLCanvasElement, { width, height, radius }: Size) {
  const context = canvas.getContext("2d");
  if (!context || width < 2 || height < 2) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const haze = readVar(canvas, "--rk-frost-haze", "#e4eefb");
  const ink = readVar(canvas, "--rk-frost", "#8fb5e6");
  const strength = Number(readVar(canvas, "--rk-frost-strength", "1")) || 1;
  const random = seeded(Math.round(width) * 31 + Math.round(height));
  const reach = Math.min(240, Math.max(110, width * 0.3));
  const corner = Math.min(110, Math.max(60, width * 0.12));
  const field = (x: number, y: number) => {
    const right = 1 - smoothstep(0, reach, width - x);
    const bottomLeft = 1 - smoothstep(0, corner, Math.hypot(x, (height - y) * 1.6));
    const edge = 1 - smoothstep(0, 10, Math.min(x, width - x, y, height - y) - radius * 0.1);
    return Math.min(1, right * (0.55 + 0.45 * (1 - smoothstep(0, height, y) * 0.4)) + bottomLeft * 0.85 + edge * 0.15);
  };

  // Haze: a coarse grid of flat cells, smoothed by upscaling.
  const cell = 6;
  const columns = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const grid = document.createElement("canvas");
  grid.width = columns;
  grid.height = rows;
  const gridContext = grid.getContext("2d");
  if (gridContext) {
    gridContext.fillStyle = haze;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        gridContext.globalAlpha = Math.min(1, field(column * cell + cell / 2, row * cell + cell / 2) * 0.9 * strength);
        gridContext.fillRect(column, row, 1, 1);
      }
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(grid, 0, 0, width, height);
  }

  // Speckles.
  context.fillStyle = ink;
  const speckles = Math.round(width * height * 0.05);
  for (let index = 0; index < speckles; index += 1) {
    const x = random() * width;
    const y = random() * height;
    const f = field(x, y);
    if (random() > f) continue;
    context.globalAlpha = (0.15 + random() * 0.4) * f * strength;
    const size = random() < 0.85 ? 0.6 : 1.1;
    context.fillRect(x, y, size, size);
  }

  // Hairline crystals from the right edge, the top-right and the bottom-left corner.
  context.strokeStyle = ink;
  context.lineCap = "round";
  const stroke = (depth: number) => {
    context.globalAlpha = (0.13 + depth * 0.07) * strength;
    context.lineWidth = 0.35 + depth * 0.15;
  };
  const grow = (x: number, y: number, angle: number, length: number, depth: number) => {
    stroke(depth);
    context.beginPath();
    context.moveTo(x, y);
    let cx = x;
    let cy = y;
    let heading = angle;
    const segments = 4;
    for (let index = 0; index < segments; index += 1) {
      heading += (random() - 0.5) * 0.35;
      cx += Math.cos(heading) * (length / segments);
      cy += Math.sin(heading) * (length / segments);
      context.lineTo(cx, cy);
      if (depth > 0 && random() < 0.55) {
        context.stroke();
        const side = random() < 0.5 ? -1 : 1;
        grow(cx, cy, heading + side * (0.5 + random() * 0.5), length * (0.3 + random() * 0.25), depth - 1);
        stroke(depth);
        context.beginPath();
        context.moveTo(cx, cy);
      }
    }
    context.stroke();
  };
  const rightCount = Math.round(height / 5) + 4;
  for (let index = 0; index < rightCount; index += 1) {
    grow(width, random() * height, Math.PI + (random() - 0.5) * 0.9, 12 + random() * reach * 0.22, 2);
  }
  const topCount = Math.round(reach / 9);
  for (let index = 0; index < topCount; index += 1) {
    grow(width - random() * reach * 0.9, 0, Math.PI / 2 + (random() - 0.5) * 0.8, 6 + random() * Math.min(26, height * 0.45), 1);
  }
  const cornerCount = Math.round(corner / 7);
  for (let index = 0; index < cornerCount; index += 1) {
    const fromBottom = random() < 0.6;
    const x = fromBottom ? random() * corner * 0.9 : 0;
    const y = fromBottom ? height : height - random() * Math.min(height, corner * 0.5);
    const angle = fromBottom ? -Math.PI / 2 + (random() - 0.3) * 1.1 : (random() - 0.6) * 1.1;
    grow(x, y, angle, 8 + random() * corner * 0.3, 1);
  }
  context.globalAlpha = 1;
}

function SnowCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const random = seeded(Date.now());
    let flakes: Flake[] = [];
    let width = 0;
    let height = 0;
    let color = "#9fc0ea";
    let frame = 0;
    let last = 0;
    let colorAge = 0;

    const readColor = () => { color = readVar(canvas, "--rk-snow-flake", color); };
    const spawn = (anywhere: boolean): Flake => ({
      x: random() * width,
      y: anywhere ? random() * height : -4,
      r: random() < 0.8 ? 0.5 + random() * 0.8 : 1.2 + random() * 0.9,
      speed: 8 + random() * 16,
      phase: random() * Math.PI * 2,
      sway: 3 + random() * 7,
    });
    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = Math.min(60, Math.round(width / 13));
      flakes = Array.from({ length: count }, () => spawn(true));
    };
    const draw = (time: number) => {
      context.clearRect(0, 0, width, height);
      context.fillStyle = color;
      for (const flake of flakes) {
        const x = flake.x + Math.sin(time / 1700 + flake.phase) * flake.sway;
        const fadeIn = Math.min(1, flake.y / (height * 0.55));
        const fadeOut = Math.min(1, (height - flake.y) / 6);
        context.globalAlpha = Math.max(0, Math.min(fadeIn, fadeOut)) * 0.9;
        context.beginPath();
        context.arc(x, flake.y, flake.r, 0, Math.PI * 2);
        context.fill();
      }
      context.globalAlpha = 1;
    };
    const tick = (time: number) => {
      const delta = last ? Math.min(0.1, (time - last) / 1000) : 0;
      last = time;
      colorAge += delta;
      if (colorAge > 1) { colorAge = 0; readColor(); }
      for (let index = 0; index < flakes.length; index += 1) {
        const flake = flakes[index]!;
        flake.y += flake.speed * delta;
        if (flake.y > height) flakes[index] = spawn(false);
      }
      draw(time);
      frame = requestAnimationFrame(tick);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (reduceMotion?.matches) { draw(0); return; }
      if (!document.hidden) frame = requestAnimationFrame(tick);
    };

    readColor();
    resize();
    start();
    const observer = new ResizeObserver(() => { resize(); if (reduceMotion?.matches) draw(0); });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", start);
    reduceMotion?.addEventListener?.("change", start);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", start);
      reduceMotion?.removeEventListener?.("change", start);
    };
  }, []);
  return <canvas ref={canvasRef} className="pointer-events-none absolute inset-x-0 bottom-[calc(100%+3px)] h-28 w-full md:h-36" />;
}

function themeKey() {
  return `${document.documentElement.getAttribute("data-theme") ?? ""} ${document.documentElement.className}`;
}

/** Seasonal decoration for the chat composer: falling snow, a snow bank on its edge and frosted glass. */
export function ComposerSnow({ force = false }: { force?: boolean }) {
  const active = force || isSnowSeason();
  const rootRef = useRef<HTMLDivElement>(null);
  const frostRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<(Size & { border: number }) | null>(null);
  const [theme, setTheme] = useState("");

  useEffect(() => {
    if (!active) return;
    const bar = rootRef.current?.parentElement;
    if (!bar) return;
    const measure = () => {
      const style = getComputedStyle(bar);
      const border = Number.parseFloat(style.borderTopWidth) || 0;
      const width = bar.offsetWidth;
      const height = bar.offsetHeight;
      const radius = Math.min(Number.parseFloat(style.borderTopLeftRadius) || 0, height / 2);
      setSize(previous => previous && previous.width === width && previous.height === height
        && previous.radius === radius && previous.border === border ? previous : { width, height, radius, border });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    const themeObserver = new MutationObserver(() => setTheme(themeKey()));
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    setTheme(themeKey());
    return () => { observer.disconnect(); themeObserver.disconnect(); };
  }, [active]);

  useEffect(() => {
    const canvas = frostRef.current;
    if (!canvas || !size) return;
    paintFrost(canvas, {
      width: size.width - size.border * 2,
      height: size.height - size.border * 2,
      radius: Math.max(0, size.radius - size.border),
    });
  }, [size, theme]);

  if (!active) return null;
  const bank = size ? snowBank(size) : null;
  return (
    <div ref={rootRef} aria-hidden data-testid="composer-snow" className="rk-composer-snow pointer-events-none absolute inset-0 -z-10 rounded-[inherit]">
      <SnowCanvas />
      <div className="absolute inset-0 overflow-hidden rounded-[inherit]">
        <canvas ref={frostRef} className="absolute inset-0 h-full w-full" />
      </div>
      {size && bank ? (
        <svg width={size.width} height={size.radius + 10} viewBox={`0 -8 ${size.width} ${size.radius + 10}`}
          className="absolute overflow-visible" style={{ left: -size.border, top: -size.border - 8 }}>
          <path d={bank.body} fill="var(--rk-snow-edge)" />
          <path d={bank.core} fill="var(--rk-snow-cap)" />
          <path d={bank.rim} fill="none" stroke="var(--rk-snow-rim)" strokeWidth="0.8" strokeLinejoin="round" />
        </svg>
      ) : null}
    </div>
  );
}
