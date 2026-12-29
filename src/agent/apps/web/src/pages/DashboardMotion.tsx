import { type RefObject, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import { type SporeForm, startSpores } from "./DashboardSpores";

type Dot = { x: number; y: number; r: number };
type Paint = (ctx: CanvasRenderingContext2D, t: number, x: number, y: number) => void;

// A stopped field has no animation frame scheduled, even under a stationary pointer.
function useField(
  ref: RefObject<HTMLCanvasElement | null>,
  width: number,
  height: number,
  duration: number,
  paint: Paint,
  redraw?: string,
) {
  const repaint = useRef<() => void>(undefined);
  const elapsed = useRef(0);
  const latest = useRef(paint);
  useLayoutEffect(() => {
    latest.current = paint;
  });
  useLayoutEffect(() => {
    const canvas = ref.current,
      ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !width || !height) return;
    const host = canvas.parentElement!;
    const dpr = Math.min(2, window.devicePixelRatio);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0,
      last = 0,
      visible = false,
      x = -100,
      y = -100;
    function draw(time: number) {
      frame = 0;
      if (!visible || document.hidden) return;
      elapsed.current = reduced.matches
        ? duration
        : Math.min(duration, elapsed.current + (last ? time - last : 0));
      last = time;
      ctx!.clearRect(0, 0, width, height);
      latest.current(ctx!, elapsed.current, reduced.matches ? -100 : x, y);
      canvas!.dataset.settled = String(elapsed.current === duration);
      if (elapsed.current < duration) frame = requestAnimationFrame(draw);
    }
    function refresh() {
      cancelAnimationFrame(frame);
      last = 0;
      frame = requestAnimationFrame(draw);
    }
    function lens(e: PointerEvent) {
      if (reduced.matches) return;
      const box = canvas!.getBoundingClientRect();
      x = e.type === "pointerleave" ? -100 : e.clientX - box.left;
      y = e.clientY - box.top;
      if (!frame) frame = requestAnimationFrame(draw);
    }
    repaint.current = refresh;
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      refresh();
    });
    observer.observe(canvas);
    document.addEventListener("visibilitychange", refresh);
    reduced.addEventListener("change", refresh);
    host.addEventListener("pointermove", lens);
    host.addEventListener("pointerleave", lens);
    return () => {
      repaint.current = undefined;
      observer.disconnect();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", refresh);
      reduced.removeEventListener("change", refresh);
      host.removeEventListener("pointermove", lens);
      host.removeEventListener("pointerleave", lens);
    };
  }, [ref, width, height, duration]);
  useLayoutEffect(() => {
    repaint.current?.();
  }, [redraw]);
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
export function SporeField({
  width,
  height,
  curve,
  baseline,
  selection,
}: {
  width: number;
  height: number;
  curve: (x: number) => number | undefined;
  baseline: number;
  selection?: [number, number];
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const dots: Dot[] = [];
  const spacing = Math.max(9, Math.ceil(Math.sqrt((width * height) / 2300)));
  for (let x = 4; x < width && dots.length < 2400; x += spacing) {
    const top = curve(x);
    if (top == null) continue;
    for (
      let y = baseline - 4 * Math.sign(baseline - top);
      (baseline - y) * (y - top) > 0 && Math.abs(y - top) > 4 && dots.length < 2400;
      y += spacing * Math.sign(top - baseline)
    ) {
      dots.push({ x, y, r: 0.7 + (1.7 * (baseline - y)) / (baseline - top) });
    }
  }
  useField(
    ref,
    width,
    height,
    900,
    (ctx, t, mx, my) => {
      for (const dot of dots) {
        ctx.fillStyle =
          selection && dot.x >= selection[0] && dot.x <= selection[1] ? "#192b20" : "#c8ee6e";
        const p = 1 - (1 - clamp((t - 120 - (320 * dot.x) / width) / 460)) ** 3;
        const lens = Math.max(0, 1 - Math.hypot(mx - dot.x, my - dot.y) / 70);
        ctx.globalAlpha = p * (0.12 + 0.29 * dot.r + 0.09 * lens);
        ctx.beginPath();
        ctx.arc(
          dot.x,
          dot.y + (1 - p) * (baseline - dot.y),
          dot.r * (1 + 0.7 * lens),
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
    },
    selection?.join(","),
  );
  return <canvas ref={ref} inert className="panel-field" style={{ width, height }} />;
}

/** The welcome scene. `form` holds one shape. Null lets the scene play by itself. */
export function EmptyField({
  form,
  paused,
  onForm,
}: {
  form: SporeForm | null;
  paused: boolean;
  onForm: (form: SporeForm) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof startSpores>>(undefined);
  const report = useEffectEvent(onForm);
  useEffect(() => {
    const started = startSpores(ref.current!, (next) => report(next));
    scene.current = started;
    return started.destroy;
  }, []);
  useEffect(() => scene.current?.pause(paused), [paused]);
  useEffect(() => scene.current?.hold(form), [form]);
  return <canvas ref={ref} inert className="panel-empty-field" />;
}
