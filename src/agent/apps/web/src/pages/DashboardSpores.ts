// The welcome scene. One cloud of spores grows a mushroom out of a mycelium floor and
// regroups into whatever the person is about to track. All motion runs on the GPU.

/** 0 is the mushroom at rest. 1 to 4 follow the order of the panel suggestions. */
export type SporeForm = 0 | 1 | 2 | 3 | 4;

const COUNT = 58_000;
const FLOOR = -1.42;
const DISTANCE = 6.4;
const TAU = Math.PI * 2;
/** Idle motion stops after this long without a pointer or keyboard event. */
const REST_AFTER = 90_000;
const FORM_TIME = [6200, 4600, 4600, 4600, 4600] as const;

type Rgb = readonly [number, number, number];
const CORAL: Rgb = [1, 0.31, 0.25];
const PINK: Rgb = [1, 0.24, 0.55];
const ORANGE: Rgb = [1, 0.52, 0.16];
const GOLD: Rgb = [1, 0.77, 0.2];
const CREAM: Rgb = [1, 0.93, 0.77];
const STRAW: Rgb = [1, 0.88, 0.47];
const LIME: Rgb = [0.7, 0.96, 0.24];
const MINT: Rgb = [0.18, 0.9, 0.64];
const SKY: Rgb = [0.18, 0.74, 1];
const BLUE: Rgb = [0.36, 0.46, 1];
const VIOLET: Rgb = [0.68, 0.38, 1];
const ACCENTS: readonly Rgb[] = [LIME, MINT, GOLD, CORAL, BLUE];

// How a spore moves around its place in the form. The fraction carries its phase.
const STILL = 0;
const DRIFT = 1;
const THREAD = 2;
const BAR = 3;
const BOUNCE = 4;
const CAP = 5;
const FALL = 6;
const FLOW = 7;
const ROOTED = 8;

function random(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

/** Position and phase, colour and size for every spore of one form. */
class Form {
  readonly place = new Float32Array(COUNT * 4);
  readonly tint = new Uint8Array(COUNT * 4);
  set(
    i: number,
    x: number,
    y: number,
    z: number,
    kind: number,
    phase: number,
    color: Rgb,
    light: number,
    size: number,
  ) {
    const j = i * 4;
    this.place[j] = x;
    this.place[j + 1] = y;
    this.place[j + 2] = z;
    this.place[j + 3] = kind + Math.min(0.999, Math.max(0, phase));
    for (let c = 0; c < 3; c++) this.tint[j + c] = Math.min(255, color[c]! * light * 255);
    this.tint[j + 3] = Math.min(255, size * 85);
  }
  copy(from: Form, i: number) {
    for (let j = i * 4; j < i * 4 + 4; j++) {
      this.place[j] = from.place[j]!;
      this.tint[j] = from.tint[j]!;
    }
  }
}

type Thread = { x: number; z: number; along: number; color: Rgb }[];
function grow(rand: () => number) {
  const threads: Thread[] = [];
  const inks = [LIME, MINT, LIME, SKY, GOLD, MINT, PINK, BLUE];
  function walk(x: number, z: number, angle: number, along: number, color: Rgb, depth: number) {
    const thread: Thread = [];
    let heading = angle;
    const reach = depth === 0 ? 1 : along + (1 - along) * (0.35 + rand() * 0.5);
    for (let d = along; d < reach; d += 0.0135) {
      thread.push({ x, z, along: d, color });
      heading += (rand() - 0.5) * 0.62 + (angle - heading) * 0.12;
      x += Math.cos(heading) * 0.096;
      z += Math.sin(heading) * 0.074;
      if (depth < 2 && rand() < 0.05)
        walk(
          x,
          z,
          heading + (rand() < 0.5 ? -1 : 1) * (0.42 + rand() * 0.55),
          d,
          rand() < 0.34 ? inks[Math.floor(rand() * inks.length)]! : color,
          depth + 1,
        );
    }
    if (thread.length > 2) threads.push(thread);
  }
  for (let i = 0; i < 15; i++)
    walk(0, 0, (i / 15) * TAU + rand() * 0.2, 0, inks[i % inks.length]!, 0);
  return threads;
}
const hill = (x: number, z: number) =>
  FLOOR + 0.07 * Math.sin(x * 1.1 + 0.6) * Math.cos(z * 0.9) - 0.012 * (x * x + z * z) ** 0.8;

function buildForms() {
  const rand = random(20_261);
  const near = (spread: number) => (rand() + rand() + rand() - 1.5) * spread;
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  const forms = Array.from({ length: 5 }, () => new Form());
  const [mushroom, chat, tasks, goals, report] = forms as [Form, Form, Form, Form, Form];
  const threads = grow(rand);
  const steps = threads.flatMap((thread) =>
    thread.slice(1).map((to, i) => [thread[i]!, to] as const),
  );

  const warts = Array.from({ length: 17 }, (_, i) => ({
    turn: i * 2.39996,
    tilt: 0.16 + 1.22 * Math.sqrt((i + 0.4) / 17),
    size: 0.09 + ((i * 7) % 5) * 0.021,
  }));
  // A mushroom of any size. The largest one also breathes and sheds spores.
  function fungus(
    form: Form,
    i: number,
    [x, y, z, scale]: readonly [number, number, number, number],
    cap: readonly Rgb[],
    stem: readonly Rgb[],
    main: boolean,
  ) {
    const part = rand();
    const turn = rand() * TAU;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const put = (
      px: number,
      py: number,
      pz: number,
      kind: number,
      phase: number,
      color: Rgb,
      light: number,
      size: number,
    ) =>
      form.set(
        i,
        x + px * scale,
        y + py * scale,
        z + pz * scale,
        main ? kind : ROOTED,
        phase,
        color,
        light,
        size * (main ? 1 : 0.72),
      );
    if (part < 0.6) {
      const tilt = 1.74 * Math.sqrt(rand());
      const under = Math.max(0, tilt - 1.5);
      const lip = 1.36 * Math.sin(Math.min(tilt, 1.5)) - under * 0.32;
      let r = lip * (1 + 0.025 * Math.sin(turn * 5 + 1));
      let h = 1.5 + 0.94 * Math.cos(tilt) - under * 0.2 + 0.05 * Math.sin(turn * 3) * (tilt / 1.7);
      let wart = false;
      for (const w of warts) {
        const dx = Math.sin(tilt) * Math.cos(turn) - Math.sin(w.tilt) * Math.cos(w.turn);
        const dz = Math.sin(tilt) * Math.sin(turn) - Math.sin(w.tilt) * Math.sin(w.turn);
        const dy = Math.cos(tilt) - Math.cos(w.tilt);
        const gap = Math.hypot(dx, dy, dz);
        if (gap < w.size) {
          wart = true;
          const lift = 0.09 * Math.sqrt(1 - (gap / w.size) ** 2);
          r += lift * Math.sin(tilt);
          h += lift * Math.cos(tilt);
        }
      }
      // Bake a key light from the upper left so the dome reads as a volume.
      const sun = Math.max(
        0,
        -0.5 * Math.sin(tilt) * c + 0.62 * Math.cos(tilt) + 0.6 * Math.sin(tilt) * s,
      );
      const rim = Math.max(0, tilt - 1.12) * 0.7;
      const step = Math.min(cap.length - 1, Math.max(0, ((tilt + near(0.36)) / 1.74) * cap.length));
      put(
        r * c,
        h,
        r * s,
        CAP,
        tilt / 1.75,
        wart ? STRAW : cap[Math.floor(step)]!,
        (wart ? 0.5 : 0.32) + 0.68 * sun + rim,
        wart ? 1.35 : 0.85 + rand() * 0.5,
      );
    } else if (part < 0.78) {
      const blade = (Math.round((turn / TAU) * 72) / 72) * TAU;
      const r = 0.2 + 1.1 * Math.sqrt(rand());
      put(
        r * Math.cos(blade),
        1.36 + 0.13 * Math.sin((r / 1.3) * Math.PI) - rand() * 0.1,
        r * Math.sin(blade),
        CAP,
        r / 1.4,
        rand() < 0.7 ? GOLD : ORANGE,
        0.34 + 0.4 * (r / 1.3),
        0.62,
      );
    } else if (part < 0.985) {
      const up = rand();
      const skirt = rand() < 0.2;
      const bend = 0.13 * Math.sin(up * 2.6);
      const width = skirt
        ? 0.24 + 0.27 * Math.sqrt(rand())
        : 0.19 + 0.17 * (1 - up) ** 3 + 0.05 * up ** 6;
      const h = skirt ? 1.04 - (width - 0.24) * 0.55 + 0.03 * Math.sin(turn * 9) : up * 1.46;
      const bright = 0.42 + 0.55 * Math.max(0, 0.55 * s - 0.6 * c);
      put(
        bend + width * c,
        h,
        width * s,
        FLOW,
        up,
        skirt
          ? STRAW
          : (stem[Math.min(stem.length - 1, Math.floor((1 - up + near(0.2)) * stem.length))] ??
              stem[0]!),
        bright,
        0.85,
      );
    } else if (main) {
      const r = 0.35 + 0.9 * rand();
      put(r * c, 1.3, r * s, FALL, rand(), pick([GOLD, CREAM, PINK, LIME]), 1, 1.25);
    } else put(0.2 * c, 0.02, 0.2 * s, ROOTED, 0, stem[0]!, 0.7, 0.8);
  }

  const sprouts = [
    { at: [-1.95, 0.9, 0.4], caps: [GOLD, ORANGE, CORAL], stem: [LIME, MINT] },
    { at: [1.98, 0.35, 0.5], caps: [SKY, BLUE, VIOLET], stem: [MINT, SKY] },
    { at: [2.72, -1.5, 0.36], caps: [LIME, MINT, SKY], stem: [LIME, GOLD] },
    { at: [-3.15, -1.2, 0.46], caps: [PINK, VIOLET, BLUE], stem: [SKY, MINT] },
    { at: [-4.7, 0.5, 0.34], caps: [MINT, SKY, BLUE], stem: [LIME, MINT] },
  ] as const;

  const ring = (tube: number) => {
    const a = rand() * TAU;
    return [Math.cos(a) * tube, Math.sin(a) * tube] as const;
  };
  // A speech bubble with a solid rim, a lit face and a tail.
  function bubble(
    i: number,
    [x, y, z, w, h]: readonly [number, number, number, number, number],
    side: number,
    inks: readonly Rgb[],
    content: () => void,
  ) {
    const part = rand();
    if (part > 0.74) return content();
    const corner = 0.36;
    let px = 0;
    let py = 0;
    const edge = part < 0.46;
    if (part < 0.07) {
      const t = rand();
      const b = rand();
      px = side * (w - 0.42 - 0.38 * b * (1 - t));
      px += side * 0.2 * t;
      py = -h - 0.42 * t;
    } else if (edge) {
      const straight = [2 * (w - corner), 2 * (h - corner)] as const;
      const arc = (Math.PI / 2) * corner;
      let d = rand() * 2 * (straight[0] + straight[1] + 2 * arc);
      const half = straight[0] + straight[1] + 2 * arc;
      const flip = d > half ? -1 : 1;
      d %= half;
      if (d < straight[0]) {
        px = d - (w - corner);
        py = h;
      } else if (d < straight[0] + arc) {
        const a = Math.PI / 2 - (d - straight[0]) / corner;
        px = w - corner + Math.cos(a) * corner;
        py = h - corner + Math.sin(a) * corner;
      } else if (d < straight[0] + arc + straight[1]) {
        px = w;
        py = h - corner - (d - straight[0] - arc);
      } else {
        const a = -(d - straight[0] - arc - straight[1]) / corner;
        px = w - corner + Math.cos(a) * corner;
        py = -h + corner + Math.sin(a) * corner;
      }
      px *= flip;
      py *= flip;
      const [o, p] = ring(0.045);
      px += o;
      py += p;
    } else {
      do {
        px = (rand() * 2 - 1) * w;
        py = (rand() * 2 - 1) * h;
      } while (
        Math.hypot(Math.max(0, Math.abs(px) - w + corner), Math.max(0, Math.abs(py) - h + corner)) >
        corner
      );
    }
    const mix = Math.floor(((px / w + py / h) / 4 + 0.5 + near(0.24)) * inks.length);
    const depth = edge ? near(0.24) : pick([-0.16, 0.16]);
    chat.set(
      i,
      x + px,
      y + py,
      z + depth,
      edge ? FLOW : STILL,
      Math.atan2(py, px) / TAU + 0.5,
      inks[Math.min(inks.length - 1, Math.max(0, mix))]!,
      edge ? 1 : 0.42,
      edge ? 1.12 : 0.7,
    );
  }
  function ball(
    form: Form,
    i: number,
    at: Rgb,
    r: number,
    kind: number,
    phase: number,
    color: Rgb,
  ) {
    const u = rand() * 2 - 1;
    const a = rand() * TAU;
    const q = Math.sqrt(1 - u * u);
    const light =
      0.45 + 0.6 * Math.max(0, 0.6 * u - 0.45 * q * Math.cos(a) + 0.5 * q * Math.sin(a));
    form.set(
      i,
      at[0] + r * q * Math.cos(a),
      at[1] + r * u,
      at[2] + r * q * Math.sin(a),
      kind,
      phase,
      color,
      light,
      1,
    );
  }

  const rows = [
    { width: 1.34, color: GOLD, second: ORANGE, done: true },
    { width: 0.94, color: CORAL, second: PINK, done: true },
    { width: 1.16, color: MINT, second: LIME, done: false },
    { width: 0.72, color: SKY, second: BLUE, done: false },
  ] as const;
  const rings = [
    { r: 1.42, part: 0.78, inks: [CORAL, PINK] },
    { r: 1.03, part: 0.62, inks: [GOLD, ORANGE] },
    { r: 0.64, part: 0.88, inks: [MINT, LIME] },
  ] as const;
  const bars = [
    { h: 0.72, color: CORAL },
    { h: 1.18, color: ORANGE },
    { h: 0.94, color: GOLD },
    { h: 1.62, color: LIME },
    { h: 1.34, color: MINT },
    { h: 2.06, color: SKY },
    { h: 2.44, color: BLUE },
  ] as const;
  const skins = bars.flatMap((bar, n) =>
    Array.from({ length: Math.round(bar.h * 10 + 4) }, () => n),
  );
  const trend = (t: number) => {
    const f = t * 6;
    const at = Math.min(5, Math.floor(f));
    const e = f - at;
    const ease = e * e * (3 - 2 * e);
    return FLOOR + 0.42 + bars[at]!.h * (1 - ease) + bars[at + 1]!.h * ease;
  };

  for (let i = 0; i < COUNT; i++) {
    const share = rand();
    if (share < 0.29) {
      // The mycelium stays put in every form. The rest grows out of it.
      const [from, to] = pick(steps);
      const t = rand();
      const x = from.x + (to.x - from.x) * t;
      const z = from.z + (to.z - from.z) * t;
      const wide = 0.008 + 0.034 * (1 - from.along) ** 3;
      const px = x + near(wide);
      const pz = z + near(wide);
      const fade = 1 - 0.4 * from.along;
      mushroom.set(
        i,
        px,
        hill(px, pz) + near(wide),
        pz,
        THREAD,
        from.along,
        from.color,
        fade,
        0.78,
      );
      for (const form of forms) if (form !== mushroom) form.copy(mushroom, i);
      continue;
    }
    if (share < 0.2985) {
      const color = pick([CORAL, GOLD, LIME, MINT, SKY, PINK, CREAM]);
      const front = rand() < 0.2;
      mushroom.set(
        i,
        (rand() * 2 - 1) * (front ? 2.8 : 5.4),
        FLOOR + rand() * 3.6,
        front ? 1.8 + rand() * 1.7 : (rand() * 2 - 1) * 3,
        DRIFT,
        rand(),
        color,
        1,
        front ? 2 : 0.6 + rand() * 0.8,
      );
      for (const form of forms) if (form !== mushroom) form.copy(mushroom, i);
      continue;
    }
    if (share < 0.42) {
      const { at, caps, stem } = sprouts[Math.min(4, Math.floor(rand() ** 1.2 * 5))]!;
      fungus(mushroom, i, [at[0], hill(at[0], at[1]), at[1], at[2]], caps, stem, false);
      for (const form of forms) if (form !== mushroom) form.copy(mushroom, i);
      continue;
    }

    fungus(
      mushroom,
      i,
      [0, FLOOR, 0, 1.06],
      [GOLD, ORANGE, CORAL, CORAL, CORAL, PINK, PINK],
      [MINT, MINT, LIME, SKY],
      true,
    );

    if (rand() < 0.62)
      bubble(i, [-0.34, 0.34, 0.3, 1.32, 0.76], -1, [MINT, MINT, LIME, SKY], () => {
        const n = Math.floor(rand() * 3);
        ball(
          chat,
          i,
          [-0.92 + n * 0.58, 0.34, 0.42],
          0.185,
          BOUNCE,
          n / 3.4,
          [CREAM, GOLD, LIME][n]!,
        );
      });
    else
      bubble(i, [0.86, -0.56, -0.62, 1.02, 0.5], 1, [PINK, CORAL, ORANGE, GOLD], () => {
        const n = Math.floor(rand() * 2);
        const [o, p] = ring(0.05);
        const x = 0.2 + rand() * (n ? 0.8 : 1.32);
        chat.set(i, x, -0.4 - n * 0.3 + o, -0.42 + p, FLOW, x / 2, CREAM, 0.95, 0.95);
      });

    {
      const n = Math.floor(rand() * 4);
      const row = rows[n]!;
      const y = 1.14 - n * 0.7;
      const z = 0.34 - n * 0.16;
      const part = rand();
      const color = rand() < 0.62 ? row.color : row.second;
      if (part < 0.32) {
        const a = rand() * TAU;
        const [o, p] = ring(0.045);
        tasks.set(
          i,
          -1.5 + (0.25 + o) * Math.cos(a),
          y + (0.25 + o) * Math.sin(a),
          z + p,
          FLOW,
          a / TAU,
          color,
          1,
          1.05,
        );
      } else if (part < 0.46 && row.done) {
        const t = rand() * 3;
        const [x0, y0] =
          t < 1
            ? [-0.12 + 0.09 * t, 0.01 - 0.1 * t]
            : [-0.03 + 0.085 * (t - 1), -0.09 + 0.11 * (t - 1)];
        const [o, p] = ring(0.028);
        tasks.set(i, -1.5 + x0 + o, y + y0 + p, z + 0.05, STILL, 0, CREAM, 1, 1.1);
      } else {
        const x = rand() * row.width * 2;
        const [o, p] = ring(0.125);
        const cut = x < 0.12 ? x : row.width * 2 - x < 0.12 ? row.width * 2 - x : 0.12;
        const round = Math.sqrt(Math.max(0, 1 - (1 - cut / 0.12) ** 2));
        const light = 0.42 + 0.58 * Math.max(0, (o + p) / 0.17);
        tasks.set(
          i,
          -1.06 + x,
          y + o * round,
          z + p * round,
          FLOW,
          x / 4,
          color,
          row.done ? light : light * 0.62,
          row.done ? 1 : 0.72,
        );
      }
    }

    {
      const pickRing = rand();
      if (pickRing > 0.93)
        ball(goals, i, [0, 0.1, 0.05], 0.25, STILL, 0, rand() < 0.5 ? CREAM : GOLD);
      else {
        const arc = rings[pickRing < 0.43 ? 0 : pickRing < 0.74 ? 1 : 2]!;
        const done = rand() < 0.88;
        const t = done ? rand() * arc.part : arc.part + rand() * (1 - arc.part);
        const a = TAU / 4 - t * TAU;
        const end = Math.min(t, arc.part - t) * TAU * arc.r;
        const round = done && end < 0.125 ? Math.sqrt(1 - (1 - end / 0.125) ** 2) : 1;
        const [o, p] = ring(done ? 0.125 * round : 0.03);
        const light = done ? 0.42 + 0.58 * Math.max(0, (p + o * Math.cos(a - 2.2)) / 0.14) : 0.32;
        goals.set(
          i,
          (arc.r + o) * Math.cos(a),
          0.1 + (arc.r + o) * Math.sin(a),
          p + (rings.indexOf(arc) - 1) * 0.16,
          done ? FLOW : STILL,
          t,
          rand() < 0.25 + t * 0.6 ? arc.inks[1] : arc.inks[0],
          light,
          done ? 1.05 : 0.6,
        );
      }
    }

    {
      const part = rand();
      if (part < 0.8) {
        const n = pick(skins);
        const bar = bars[n]!;
        const at = -1.56 + n * 0.52;
        const wall = Math.floor(rand() * 5);
        let u = (rand() * 2 - 1) * 0.19;
        const edge = rand() < 0.34;
        if (edge) u = Math.sign(u) * 0.19;
        const top = wall === 4;
        const v = top ? 1 : rand();
        const deep = top ? (rand() * 2 - 1) * 0.19 : wall < 2 ? 0.19 : wall === 2 ? -0.19 : u;
        const side = wall === 3 ? 0.19 * (rand() < 0.5 ? -1 : 1) : u;
        report.set(
          i,
          at + side,
          FLOOR + 0.04 + v * bar.h,
          deep,
          BAR,
          n / 7,
          bar.color,
          (top ? 1 : wall < 2 ? 0.62 : 0.4) + (edge ? 0.38 : 0),
          edge || top ? 1.05 : 0.78,
        );
      } else if (part < 0.93) {
        const t = rand();
        const [o, p] = ring(0.032);
        report.set(i, -1.56 + t * 3.12, trend(t) + o, 0.36 + p, FLOW, t, CREAM, 1, 1.1);
      } else {
        const n = Math.floor(rand() * 7);
        ball(
          report,
          i,
          [-1.56 + n * 0.52, trend(n / 6), 0.36],
          0.085,
          BOUNCE,
          n / 9,
          n === 6 ? GOLD : CREAM,
        );
      }
    }
  }

  // Order small batches from left to right so spores flow across instead of crossing at random.
  const order = Array.from({ length: 220 }, (_, i) => i);
  for (const form of forms) {
    const place = form.place.slice();
    const tint = form.tint.slice();
    for (let start = 0; start < COUNT; start += order.length) {
      const batch = order.map((i) => start + i).filter((i) => i < COUNT);
      const free = batch.filter((i) => {
        const kind = Math.floor(place[i * 4 + 3]!);
        return kind !== THREAD && kind !== DRIFT && kind !== ROOTED;
      });
      const sorted = [...free].sort((a, b) => place[a * 4]! - place[b * 4]!);
      free.forEach((to, n) => {
        form.place.set(place.subarray(sorted[n]! * 4, sorted[n]! * 4 + 4), to * 4);
        form.tint.set(tint.subarray(sorted[n]! * 4, sorted[n]! * 4 + 4), to * 4);
      });
    }
  }
  return forms;
}
let forms: Form[] | undefined;

const VIEW = `
uniform vec2 uTurn;
uniform vec4 uStage;
vec3 view(vec3 p) {
  float a = cos(uTurn.x), b = sin(uTurn.x), c = cos(uTurn.y), d = sin(uTurn.y);
  p = vec3(a * p.x + b * p.z, p.y, a * p.z - b * p.x);
  return vec3(p.x, c * p.y - d * p.z, d * p.y + c * p.z);
}
vec3 unview(vec3 p) {
  float a = cos(uTurn.x), b = sin(uTurn.x), c = cos(uTurn.y), d = sin(uTurn.y);
  p = vec3(p.x, c * p.y + d * p.z, c * p.z - d * p.y);
  return vec3(a * p.x - b * p.z, p.y, a * p.z + b * p.x);
}
float zoom(vec3 p) { return ${DISTANCE.toFixed(2)} / max(0.6, ${DISTANCE.toFixed(2)} - p.z); }
vec2 screen(vec3 p) { return uStage.xy + vec2(p.x, -p.y) * zoom(p) * uStage.z; }
`;

const MOVE = `#version 300 es
precision highp float;
layout(location=0) in vec4 aPlace;
layout(location=1) in vec4 aSpeed;
layout(location=2) in vec4 aColor;
layout(location=3) in vec4 aGoal;
layout(location=4) in vec4 aTint;
out vec4 vPlace;
out vec4 vSpeed;
out vec4 vColor;
uniform float uTime, uStep, uMorph, uBorn, uSnap;
uniform vec4 uPointer;
uniform vec2 uDrag;
uniform vec4 uBurst;
uniform vec3 uAccent;
${VIEW}
vec3 flow(vec3 p, float t) {
  return vec3(sin(p.z * 1.9 + t) + cos(p.y * 1.4 - t), sin(p.x * 1.7 - t) + cos(p.z * 2.1 + t), sin(p.y * 1.8 + t) + cos(p.x * 1.5 - t));
}
void main() {
  float seed = aPlace.w;
  float kind = floor(aGoal.w), phase = fract(aGoal.w);
  bool rooted = kind == 1. || kind == 2. || kind == 8.;
  vec3 goal = aGoal.xyz;
  float size = aTint.a * 3., pulse = 0.;
  float t = uTime;
  if (kind == 1.) {
    goal += vec3(sin(t * .21 + seed * 40.), sin(t * .17 + seed * 70.), cos(t * .19 + seed * 55.)) * vec3(.4, .5, .3);
  } else if (kind == 2.) {
    pulse = pow(max(0., sin(6.2832 * (phase * 2.6 - t * .19 + seed * .05))), 14.);
    goal.y += pulse * .035;
  } else if (kind == 3.) {
    goal.y = ${FLOOR.toFixed(2)} + (goal.y - ${FLOOR.toFixed(2)}) * (.9 + .12 * sin(t * 1.5 + phase * 9.));
  } else if (kind == 4.) {
    goal.y += .13 * pow(max(0., sin(t * 3.2 - phase * 7.)), 2.);
  } else if (kind == 5.) {
    float swell = sin(t * 1.25 - phase * 1.7);
    goal.xz *= 1. + .042 * swell * phase;
    goal.y += .05 * swell * (1. - phase * 1.6);
  } else if (kind == 6.) {
    float fall = fract(phase + t * .075);
    goal += vec3(sin(t * .5 + seed * 30.) * .5 * fall, -2.5 * fall, cos(t * .43 + seed * 50.) * .5 * fall);
    size *= smoothstep(0., .16, fall) * smoothstep(1., .8, fall);
  } else if (kind == 7.) {
    pulse = pow(max(0., sin(6.2832 * (phase - t * .24))), 18.) * .7;
  }
  size *= 1. + pulse * (kind == 2. ? 1.5 : .55);
  vec3 tint = mix(aTint.rgb, kind == 2. ? uAccent : vec3(1., .96, .86), pulse * (kind == 2. ? .85 : .5));
  vec3 place = aPlace.xyz, speed = aSpeed.xyz;
  if (uSnap > .5) {
    vPlace = vec4(goal, seed);
    vSpeed = vec4(0., 0., 0., rooted ? 1. : 0.);
    vColor = vec4(tint, size);
    return;
  }
  // Threads grow outwards from the stem. Everything else gathers with a slight stagger.
  float wait = kind == 2. ? phase * .72 : seed * .34;
  float clock = rooted ? uBorn : uMorph;
  float settled = smoothstep(wait, wait + .42, clock);
  if (rooted) size *= smoothstep(wait - .02, wait + .2, clock);
  float loose = rooted ? 0. : 1. - settled;
  vec3 pull = (goal - place) * mix(rooted ? .4 : 2.2, 30., settled);
  vec3 swirl = flow(place * 1.05, t * 1.3) + .5 * flow(place * 2.6, -t * 1.7);
  pull += swirl * (loose * 6.5 + .1);
  pull += vec3(-place.z, .55, place.x) * loose * 5.;
  // The pointer pushes spores aside in screen space and drags them along.
  vec3 seen = view(place);
  vec2 away = screen(seen) - uPointer.xy;
  float near = exp(-dot(away, away) / (uPointer.z * uPointer.z)) * uPointer.w;
  vec2 push = normalize(away + 1e-3) * near * 34. + vec2(-away.y, away.x) / uPointer.z * near * 16. + uDrag * near;
  vec2 blast = screen(seen) - uBurst.xy;
  float reach = length(blast);
  float wave = exp(-pow((reach - uBurst.z) / 74., 2.)) * uBurst.w;
  push += blast / max(reach, 1.) * wave;
  pull += unview(vec3(push.x, -push.y, (near * 9. + wave * .4) * (seed - .35)));
  speed += pull * uStep;
  speed *= exp(-uStep * mix(3.2, 7.2, settled));
  place += speed * uStep;
  vPlace = vec4(place, seed);
  vSpeed = vec4(speed, rooted ? 1. : 0.);
  vColor = mix(aColor, vec4(tint, size), 1. - exp(-uStep * (kind == 2. ? 9. : 4.2)));
}`;

const DRAW = `#version 300 es
precision highp float;
layout(location=0) in vec4 aPlace;
layout(location=1) in vec4 aSpeed;
layout(location=2) in vec4 aColor;
out vec2 vAt;
flat out vec4 vInk;
flat out vec2 vShape;
uniform vec2 uSize;
uniform float uLight;
uniform vec4 uQuiet;
${VIEW}
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  vec3 seen = view(aPlace.xyz);
  float grow = zoom(seen), unit = uStage.z * .0062;
  vec2 at = screen(seen);
  vec2 trail = (at - screen(view(aPlace.xyz - aSpeed.xyz * .03))) * .5;
  float stretch = min(length(trail), 26.);
  vec2 along = stretch > .4 ? normalize(trail) : vec2(1., 0.);
  float sharp = max(.62, aColor.a * unit * grow);
  float blur = max(0., abs(seen.z - .5) - 1.3) * unit * 2.1 * grow;
  float radius = sharp + blur;
  float alpha = clamp(sharp * sharp / (radius * radius) * 1.15, .035, 1.);
  alpha *= aSpeed.w > .5 ? smoothstep(-6.6, .6, seen.z) * .84 + .16 : smoothstep(-1.15, .45, seen.z) * .74 + .26;
  alpha /= 1. + stretch / (radius * 3.);
  // Nothing gets cut in half by the header above.
  alpha *= smoothstep(-radius, radius + 26., at.y - radius);
  vec2 gap = abs(at - uQuiet.xy) - uQuiet.zw;
  alpha *= mix(.13, 1., smoothstep(-18., 74., length(max(gap, 0.)) + min(max(gap.x, gap.y), 0.)));
  vec3 ink = aColor.rgb;
  // On paper the same spores print as saturated inks. Shade must not turn them brown.
  float top = max(max(ink.r, ink.g), max(ink.b, .01));
  vec3 print = ink / top;
  float hue = smoothstep(.26, .5, 1. - min(min(print.r, print.g), print.b));
  print = clamp(mix(vec3(dot(print, vec3(.3, .59, .11))), print, 1.25), 0., 1.) * mix(.62, .9, top);
  print = mix(vec3(.16, .23, .18), print, hue);
  ink = mix(ink * 1.1, print, uLight);
  vInk = vec4(ink * alpha, alpha * mix(.42, 1., uLight));
  vShape = vec2(radius, stretch);
  vec2 pad = vec2(radius + stretch + 1., radius + 1.);
  vAt = corner * pad;
  at += along * vAt.x + vec2(-along.y, along.x) * vAt.y;
  gl_Position = aColor.a < .02 ? vec4(2., 2., 2., 1.) : vec4(at / uSize * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);
}`;

const FILL = `#version 300 es
precision mediump float;
in vec2 vAt;
flat in vec4 vInk;
flat in vec2 vShape;
out vec4 color;
uniform float uDensity;
void main() {
  float edge = length(vec2(max(0., abs(vAt.x) - vShape.y), vAt.y)) - vShape.x;
  color = vInk * clamp(.5 - edge * uDensity, 0., 1.);
}`;

function program(gl: WebGL2RenderingContext, vertex: string, fragment: string, record?: string[]) {
  const made = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
    gl.deleteShader(shader);
  }
  if (record) gl.transformFeedbackVaryings(made, record, gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(made);
  if (!gl.getProgramParameter(made, gl.LINK_STATUS)) {
    // A lost context also fails to link. The caller falls back to the still drawing.
    gl.deleteProgram(made);
    return null;
  }
  const cache = new Map<string, WebGLUniformLocation | null>();
  return {
    made,
    at(name: string) {
      if (!cache.has(name)) cache.set(name, gl.getUniformLocation(made, name));
      return cache.get(name)!;
    },
  };
}

type Stage = { x: number; y: number; scale: number };
type Box = readonly [x: number, y: number, halfWidth: number, halfHeight: number];

/** A plain drawing of one form for browsers without WebGL2. */
function sketch(
  ctx: CanvasRenderingContext2D,
  form: Form,
  stage: Stage,
  quiet: Box,
  light: boolean,
) {
  const [yaw, pitch] = [-0.22, 0.16];
  const [a, b, c, d] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
  for (let i = 0; i < COUNT; i += 4) {
    const [px, py, pz] = form.place.subarray(i * 4, i * 4 + 3) as unknown as Rgb;
    const z1 = a * pz - b * px;
    const z = d * py + c * z1;
    const near = DISTANCE / Math.max(0.6, DISTANCE - z);
    const x = stage.x + (a * px + b * pz) * near * stage.scale;
    const y = stage.y - (c * py - d * z1) * near * stage.scale;
    if (Math.abs(x - quiet[0]) < quiet[2] && Math.abs(y - quiet[1]) < quiet[3]) continue;
    const [r, g, bl, size] = form.tint.subarray(i * 4, i * 4 + 4) as unknown as [
      number,
      number,
      number,
      number,
    ];
    const k = light ? 0.8 : 1;
    ctx.fillStyle = `rgb(${r * k} ${g * k} ${bl * k})`;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.8, (size / 85) * stage.scale * 0.009 * near), 0, TAU);
    ctx.fill();
  }
}

/**
 * Draws into the canvas until destroyed. `onForm` reports the form shown while the scene
 * plays by itself, so the matching suggestion can light up.
 */
export function startSpores(canvas: HTMLCanvasElement, onForm: (form: SporeForm) => void) {
  const host = canvas.parentElement!;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let gl: WebGL2RenderingContext | null = null;
  let move: ReturnType<typeof program> = null;
  let draw: ReturnType<typeof program> = null;
  let state: { data: WebGLBuffer; feed: WebGLTransformFeedback; paint: WebGLVertexArrayObject }[] =
    [];
  let steps: WebGLVertexArrayObject[][] = [];
  let shape: SporeForm = 0;
  let held: SporeForm | null = null;
  let paused = false;
  let gone = false;
  let ready = false;
  let tired = false;
  let visible = false;
  let frame = 0;
  let last = 0;
  let time = 0;
  let morph = 0;
  let born = 0;
  let shown = 0;
  let idle = 0;
  let turn = 0;
  let current = 0;
  let count = COUNT;
  let slow = 0;
  let fast = 0;
  let [width, height, density] = [0, 0, 1];
  let stage: Stage = { x: 0, y: 0, scale: 1 };
  let quiet: Box = [-1e4, -1e4, 0, 0];
  const pointer = { x: -1e4, y: -1e4, dx: 0, dy: 0, force: 0, on: false, tiltX: 0, tiltY: 0 };
  const burst = { x: 0, y: 0, age: 9 };
  const still = () => paused || tired || reduced.matches || !gl;

  function load() {
    forms ??= buildForms();
    gl = canvas.getContext("webgl2", {
      antialias: false,
      depth: false,
      powerPreference: "low-power",
    });
    if (!gl || gl.isContextLost()) return;
    move = program(
      gl,
      MOVE,
      "#version 300 es\nprecision lowp float;out vec4 c;void main(){c=vec4(0.);}",
      ["vPlace", "vSpeed", "vColor"],
    );
    draw = program(gl, DRAW, FILL);
    if (!move || !draw) return;
    const context = gl;
    const buffer = (data: ArrayBufferView, usage: number) => {
      const made = context.createBuffer();
      context.bindBuffer(context.ARRAY_BUFFER, made);
      context.bufferData(context.ARRAY_BUFFER, data, usage);
      return made;
    };
    const rand = random(77);
    const seedling = new Float32Array(COUNT * 12);
    for (let i = 0; i < COUNT; i++) {
      const angle = rand() * TAU;
      const r = 0.5 * Math.sqrt(rand());
      const rooted = Math.floor(forms![0]!.place[i * 4 + 3]!) === DRIFT;
      const goal = forms![0]!.place.subarray(i * 4, i * 4 + 3);
      seedling.set(
        rooted ? goal : [Math.cos(angle) * r, FLOOR + rand() * 0.06, Math.sin(angle) * r],
        i * 12,
      );
      seedling[i * 12 + 3] = rand();
    }
    const goals = forms.map((form) => [
      buffer(form.place, context.STATIC_DRAW),
      buffer(form.tint, context.STATIC_DRAW),
    ]);
    state = [0, 1].map(() => {
      const data = buffer(seedling, context.DYNAMIC_COPY);
      const paint = context.createVertexArray();
      context.bindVertexArray(paint);
      read(data, 1);
      const feed = context.createTransformFeedback();
      context.bindTransformFeedback(context.TRANSFORM_FEEDBACK, feed);
      context.bindBufferBase(context.TRANSFORM_FEEDBACK_BUFFER, 0, data);
      context.bindTransformFeedback(context.TRANSFORM_FEEDBACK, null);
      return { data, paint, feed };
    });
    function read(data: WebGLBuffer, divisor: number) {
      context.bindBuffer(context.ARRAY_BUFFER, data);
      for (const slot of [0, 1, 2]) {
        context.enableVertexAttribArray(slot);
        context.vertexAttribPointer(slot, 4, context.FLOAT, false, 48, slot * 16);
        context.vertexAttribDivisor(slot, divisor);
      }
    }
    steps = state.map(({ data }) =>
      goals.map(([place, tint]) => {
        const array = context.createVertexArray();
        context.bindVertexArray(array);
        read(data, 0);
        context.bindBuffer(context.ARRAY_BUFFER, place!);
        context.enableVertexAttribArray(3);
        context.vertexAttribPointer(3, 4, context.FLOAT, false, 0, 0);
        context.bindBuffer(context.ARRAY_BUFFER, tint!);
        context.enableVertexAttribArray(4);
        context.vertexAttribPointer(4, 4, context.UNSIGNED_BYTE, true, 0, 0);
        return array;
      }),
    );
    context.bindVertexArray(null);
    context.bindBuffer(context.ARRAY_BUFFER, null);
    context.bindBuffer(context.TRANSFORM_FEEDBACK_BUFFER, null);
  }

  // The page decides where the artwork and the copy go. The scene follows both boxes.
  function measure() {
    const box = canvas.getBoundingClientRect();
    [width, height] = [box.width, box.height];
    density = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(width * density);
    const h = Math.round(height * density);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const art = host.querySelector(".panel-empty-art")?.getBoundingClientRect() ?? box;
    const copy = host.querySelector(".panel-empty-copy")?.getBoundingClientRect();
    stage = {
      x: art.left - box.left + art.width / 2,
      y: art.top - box.top + art.height * 0.51,
      scale: Math.min(art.width / 3.95, art.height / 3.25),
    };
    if (copy)
      quiet = [
        copy.left - box.left + copy.width / 2,
        copy.top - box.top + copy.height / 2,
        copy.width / 2,
        copy.height / 2,
      ];
  }

  function advance(step: number, snap: boolean) {
    if (!gl || !move) return;
    // biome-ignore lint/correctness/useHookAtTopLevel: a WebGL call, not a React hook.
    gl.useProgram(move.made);
    view(move);
    gl.uniform1f(move.at("uTime"), time);
    gl.uniform1f(move.at("uStep"), step);
    gl.uniform1f(move.at("uMorph"), morph);
    gl.uniform1f(move.at("uBorn"), born);
    gl.uniform1f(move.at("uSnap"), snap ? 1 : 0);
    gl.uniform4f(
      move.at("uPointer"),
      pointer.x,
      pointer.y,
      Math.max(46, stage.scale * 0.46),
      pointer.force,
    );
    gl.uniform2f(move.at("uDrag"), pointer.dx, pointer.dy);
    gl.uniform4f(
      move.at("uBurst"),
      burst.x,
      burst.y,
      burst.age * 760,
      burst.age < 1.1 ? 64 * (1 - burst.age / 1.1) ** 2 : 0,
    );
    gl.uniform3fv(move.at("uAccent"), ACCENTS[shape]!);
    gl.bindVertexArray(steps[current]![shape]!);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, state[1 - current]!.feed);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    current = 1 - current;
  }
  function view(target: NonNullable<ReturnType<typeof program>>) {
    gl!.uniform2f(
      target.at("uTurn"),
      -0.22 + Math.sin(turn * 0.21) * 0.3 + pointer.tiltX,
      0.16 + Math.sin(turn * 0.16) * 0.04 + pointer.tiltY,
    );
    gl!.uniform4f(target.at("uStage"), stage.x, stage.y, stage.scale, 0);
  }
  function paint() {
    const light = document.documentElement.dataset.theme !== "dark";
    if (!gl || !draw) {
      const ctx = canvas.getContext("2d");
      if (!ctx || !forms) return;
      ctx.setTransform(density, 0, 0, density, 0, 0);
      ctx.clearRect(0, 0, width, height);
      sketch(ctx, forms[shape]!, stage, quiet, light);
      return;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    // biome-ignore lint/correctness/useHookAtTopLevel: a WebGL call, not a React hook.
    gl.useProgram(draw.made);
    view(draw);
    gl.uniform2f(draw.at("uSize"), width, height);
    gl.uniform1f(draw.at("uDensity"), density);
    gl.uniform1f(draw.at("uLight"), light ? 1 : 0);
    gl.uniform4f(draw.at("uQuiet"), ...(quiet as [number, number, number, number]));
    gl.bindVertexArray(state[current]!.paint);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    gl.bindVertexArray(null);
  }

  function become(next: SporeForm) {
    if (next === shape) return;
    shape = next;
    morph = 0;
    shown = 0;
  }
  function tick(now: number) {
    frame = 0;
    if (gone || !ready || !visible || document.hidden || !width || !height) return;
    const passed = last ? now - last : 16;
    last = now;
    if (still()) {
      const next = held ?? (reduced.matches ? 0 : shape);
      if (reduced.matches || next !== shape || !morph) {
        shape = next;
        time = 2.2;
        morph = born = 1;
        advance(0, true);
      }
      paint();
      canvas.dataset.settled = "true";
      return;
    }
    canvas.dataset.settled = "false";
    idle += passed;
    shown += passed;
    if (held !== null) become(held);
    else if (shown > FORM_TIME[shape]) {
      become(((shape + 1) % FORM_TIME.length) as SporeForm);
      onForm(shape);
    }
    const step = Math.min(0.033, passed / 1000);
    // Weak graphics draw fewer spores. If that is not enough, or whole frames stall, the
    // scene stays still so the page keeps responding.
    if (passed > 40) slow += passed > 200 ? 17 : passed > 80 ? 3 : 1;
    else fast++;
    if (slow + fast > 50) {
      if (slow > fast * 2) {
        if (passed < 200 && count > COUNT / 4) count = Math.floor(count * 0.7);
        else {
          tired = true;
          morph = 0;
        }
      }
      slow = fast = 0;
    }
    time += step;
    turn += step;
    morph = Math.min(1, morph + step / 1.75);
    born = Math.min(1, born + step / 2.2);
    burst.age += step;
    const ease = 1 - Math.exp(-step * 7);
    pointer.force += ((pointer.on ? 1 : 0) - pointer.force) * ease;
    pointer.dx *= 1 - ease;
    pointer.dy *= 1 - ease;
    const tilt = pointer.on
      ? [(pointer.x / width - 0.5) * 0.42, (pointer.y / height - 0.5) * 0.2]
      : [0, 0];
    pointer.tiltX += (tilt[0]! - pointer.tiltX) * ease * 0.4;
    pointer.tiltY += (tilt[1]! - pointer.tiltY) * ease * 0.4;
    advance(step, false);
    paint();
    if (idle < REST_AFTER) frame = requestAnimationFrame(tick);
  }
  function wake() {
    idle = 0;
    if (frame || gone) return;
    last = 0;
    frame = requestAnimationFrame(tick);
  }
  function resize() {
    measure();
    // Repaint before the browser shows the resized, empty canvas.
    if (ready && visible && width && height) paint();
    wake();
  }

  function onMove(event: PointerEvent) {
    if (reduced.matches || event.pointerType === "touch") return;
    const box = canvas.getBoundingClientRect();
    const [x, y] = [event.clientX - box.left, event.clientY - box.top];
    if (pointer.on) {
      pointer.dx = Math.max(-46, Math.min(46, pointer.dx + (x - pointer.x) * 0.9));
      pointer.dy = Math.max(-46, Math.min(46, pointer.dy + (y - pointer.y) * 0.9));
    }
    Object.assign(pointer, { x, y, on: true });
    if (!still()) wake();
  }
  function onLeave() {
    pointer.on = false;
  }
  function onPress(event: PointerEvent) {
    if (still()) return;
    const box = canvas.getBoundingClientRect();
    Object.assign(burst, { x: event.clientX - box.left, y: event.clientY - box.top, age: 0 });
    wake();
  }
  function onLost(event: Event) {
    event.preventDefault();
    state = [];
    move = draw = null;
    cancelAnimationFrame(frame);
    visible = false;
  }
  function onRestored() {
    load();
    visible = true;
    wake();
  }

  // Let the copy paint first. Building the cloud takes a moment.
  const boot = setTimeout(() => {
    load();
    ready = true;
    measure();
    wake();
  }, 40);
  const seen = new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting;
    wake();
  });
  seen.observe(canvas);
  const sized = new ResizeObserver(resize);
  sized.observe(canvas);
  for (const selector of [".panel-empty-art", ".panel-empty-copy"]) {
    const part = host.querySelector(selector);
    if (part) sized.observe(part);
  }
  const themed = new MutationObserver(wake);
  themed.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  const off = new AbortController();
  const listen = { signal: off.signal, passive: true };
  const onVisibility = () => {
    // The time spent in another tab is neither a slow frame nor a rest.
    last = 0;
    wake();
  };
  document.addEventListener("visibilitychange", onVisibility, listen);
  window.addEventListener("keydown", wake, listen);
  reduced.addEventListener("change", wake, listen);
  host.addEventListener("pointermove", onMove, listen);
  host.addEventListener("pointerleave", onLeave, listen);
  host.addEventListener("pointerdown", onPress, listen);
  canvas.addEventListener("webglcontextlost", onLost, { signal: off.signal });
  canvas.addEventListener("webglcontextrestored", onRestored, listen);

  return {
    /** Keep one form in view, or let the scene play when null. */
    hold(next: SporeForm | null) {
      held = next;
      if (next === null) shown = 0;
      canvas.dataset.settled = "false";
      wake();
    },
    pause(next: boolean) {
      paused = next;
      // Resuming is a request to try again.
      if (!next) tired = false;
      slow = fast = 0;
      wake();
    },
    destroy() {
      gone = true;
      clearTimeout(boot);
      cancelAnimationFrame(frame);
      off.abort();
      seen.disconnect();
      sized.disconnect();
      themed.disconnect();
      // React may mount the same canvas again right away in development.
      setTimeout(() => {
        if (!canvas.isConnected) gl?.getExtension("WEBGL_lose_context")?.loseContext();
      });
    },
  };
}
