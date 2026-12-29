// A 660 × 460 botanical print. Keep the four fruiting tips in suggestion order.
const shoots = [
  [229, 445, 44, 379, 59, 196],
  [106, 341, 13, 127, 156, 66],
  [643, 337, 704, 76, 524, 48],
  [406, 465, 484, 268, 603, 210],
] as const;
const symbols = [
  "M-12 3Q-19 -13 -4 -13Q9 -13 7 -3Q6 5 -6 4L-13 8ZM11 -5Q20 1 13 9L15 14L8 11Q0 13 -2 9",
  "M-14 -8l3 3 5 -6M0 -8h13M-14 2l3 3 5 -6M0 2h13M-14 12l3 3 5 -6M0 12h13",
  "M13 0A13 13 0 1 1 0 -13M7 0A7 7 0 1 1 0 -7M0 0L13 -13M7 -13v6h6",
  "M-10 -14H3L11 -6V14H-10ZM3 -14V-6H11M-5 0H5M-5 6H3",
];

// All three caps use the same engraved texture at different sizes and angles.
// Build it lazily so opening a report alone never allocates canvas resources.
let capGrain: Path2D | undefined;

export function gardenInks(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  const ink = (name: string) => style.getPropertyValue("--garden-" + name).trim();
  return {
    moss: ink("moss"),
    paper: ink("paper"),
    coral: ink("coral"),
    gold: ink("gold"),
    lime: ink("lime"),
    mint: ink("mint"),
    blue: ink("blue"),
  };
}

export function paintGarden(
  ctx: CanvasRenderingContext2D,
  inks: ReturnType<typeof gardenInks>,
  entry: number,
  active: number | null,
  pulse: number,
  pointerX: number,
  pointerY: number,
) {
  const { moss, paper, coral, gold, lime, mint, blue } = inks;
  const colors = [mint, gold, coral, blue];
  const remaining = (1 - entry) ** 2;
  const tau = Math.PI * 2;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  function fill(color: string, path: string) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  }
  function line(color: string, width: number, path: string) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke(new Path2D(path));
  }
  function spot(color: string, x: number, y: number, r: number, h = r, angle = 0) {
    ctx.beginPath();
    ctx.ellipse(x, y, r, h, angle, 0, tau);
    ctx.fillStyle = color;
    ctx.fill();
  }

  // Stable stipple coordinates even when the canvas resizes or motion pauses.
  let seed = 131;
  function noise() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }
  for (let i = 0; i < 138; i++) {
    let x = 20 + noise() * 664;
    let y = 12 + noise() * 440 + remaining * (10 + noise() * 50);
    const color = colors[i % 4]!;
    const lift = Math.max(0, 1 - Math.hypot(x - pointerX, y - pointerY) / 98);
    x += (x - pointerX) * lift * 0.7;
    y -= 18 * lift;
    spot(color, x, y, 0.55 + noise() ** 4 * 2.3 + lift * 2.5);
    if (i % 13 === 0) {
      spot(paper, x, y, 1.3, 8);
      spot(paper, x, y, 6, 1.3);
    }
  }

  // Mycelium, with pairs of fine forks and seed pods along the outer strands.
  line(
    lime,
    2,
    "M-15 468C154 402 30 324 29 289M100 419Q28 387 5 411M98 397Q110 333 66 314M446 487Q584 345 706 412M556 434Q614 365 668 369M631 352Q567 215 690 185",
  );
  line(
    mint,
    1.4,
    "M18 468Q114 402 70 345M35 422L18 390M514 480Q543 364 707 338M604 374Q595 318 658 297M28 268Q75 303 48 377",
  );
  for (const [x, y, a] of [
    [29, 289, -0.5],
    [66, 314, -0.8],
    [18, 390, -0.7],
    [646, 302, 1.1],
    [591, 265, -0.5],
  ] as const) {
    spot(lime, x, y, 5, 12, a);
    spot(moss, x, y, 1, 8, a);
  }
  for (const [x, y, u, v, endX, endY] of shoots) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(u, v, endX, endY);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = lime;
    ctx.stroke();
  }

  if (!capGrain) {
    capGrain = new Path2D();
    for (let i = 0; i < 410; i++) {
      const x = noise() * 498 - 249;
      const y = 18 - noise() ** 2 * 169;
      const r = noise() * 1.6 + 0.45;
      capGrain.moveTo(x + r, y);
      capGrain.arc(x, y, r, 0, tau);
    }
  }
  const grain = capGrain;

  // Each cap has a fluted folded lip. The ribs fan out from the stem to
  // points along the lower rim, then disappear under the forward lobe.
  function cap(x: number, y: number, scale: number, angle: number, color: string, shade: string) {
    ctx.save();
    const breeze = Math.max(0, 1 - Math.hypot(pointerX - x, pointerY - y) / (310 * scale));
    ctx.translate(x, y + (remaining * 43 - breeze * 12) * scale);
    ctx.rotate(angle + remaining * 0.09 + breeze * (pointerX - x) * 0.00072);
    ctx.scale(scale, scale);
    const bowl = "M-242 0C-161 132 137 141 238 -5Q23 -160 -242 0Z";
    fill(shade, bowl);
    ctx.save();
    ctx.clip(new Path2D(bowl));
    ctx.beginPath();
    const count = Math.ceil(108 * scale ** 0.55);
    for (let i = 0; i <= count; i++) {
      const f = i / count;
      const s = 1 - f;
      const dx = -242 * s ** 3 - 483 * s * s * f + 411 * s * f * f + 238 * f ** 3;
      const dy = 396 * s * s * f + 423 * s * f * f - 5 * f ** 3;
      const wave =
        17 * Math.sin(entry * 14 - f * 9) * Math.sin(entry * Math.PI) +
        12 * breeze * Math.sin(f * 9 - pointerX / 34);
      ctx.moveTo(-19 + dx * 0.09, -16);
      ctx.quadraticCurveTo(dx * 0.64 + wave, dy * 0.97 - 46, dx, dy + 2);
    }
    ctx.strokeStyle = paper;
    ctx.lineWidth = 1.65 / Math.sqrt(scale);
    ctx.stroke();
    ctx.restore();
    line(paper, 3, "M-242 0C-161 132 137 141 238 -5");
    const dome =
      "M-243 1C-241 -31 -208 -43 -184 -60C-132 -96 -119 -144 -40 -150C39 -156 62 -105 121 -83C182 -60 236 -47 240 -5C201 26 128 30 56 5C-29 -24 -88 -39 -161 -15Q-216 3 -243 1Z";
    fill(color, dome);
    ctx.save();
    ctx.clip(new Path2D(dome));
    fill(shade, "M-256 9Q-138 -76 -8 -34C104 -2 179 40 259 -33L244 67H-242Z");
    ctx.globalAlpha = 0.32;
    fill(shade, "M-36 -151C75 -134 13 -48 176 15Q256 5 244 -28L108 -117Z");
    ctx.fill(grain);
    ctx.globalAlpha = 1;
    for (let i = 0; i < 8; i++) {
      line(paper, 1.55, `M${-190 + 9 * i} ${-41 - i * 2}Q${-157 + 8 * i} -62 ${-123 + 6 * i} -102`);
      line(shade, 1.45, `M${74 + 7 * i} -82Q${85 + 8 * i} -40 ${155 + 8 * i} -15`);
    }
    for (const [sx, sy, r, a] of [
      [-66, -119, 22, -0.38],
      [-23, -77, 12, 0.1],
      [25, -112, 14, 0.58],
      [55, -55, 22, 0.57],
      [-83, -63, 8, -0.54],
      [157, -34, 10, 0.4],
      [-24, -135, 6, 0],
    ] as const) {
      spot(paper, sx, sy, r, r * 0.58, a);
      spot(color, sx + 2, sy + 1, r * 0.54, r * 0.28, a);
    }
    ctx.restore();
    line(paper, 3.5, "M-242 0Q-216 3 -161 -15C-88 -39 -29 -24 56 5C128 30 201 26 238 -5");
    ctx.restore();
  }

  // Bent stipe with carved grain, a deep green fold and a flared base.
  fill(mint, "M237 489C472 368 201 327 285 180L349 167C316 286 539 346 410 490Z");
  fill(moss, "M293 235C216 328 493 379 287 482C460 336 219 342 293 235Z");
  for (let i = 0; i < 13; i++) {
    line(
      i % 4 ? moss : paper,
      i % 4 ? 1.35 : 3,
      `M${299 + i * 3} 218C${266 + i * 5} 306 ${499 + i * 5} 354 ${303 + i * 11} 491`,
    );
  }
  cap(324, 194, 1, -0.21, coral, moss);
  fill(paper, "M147 483Q217 423 157 347L182 345Q267 412 220 481Z");
  line(moss, 3, "M173 369Q242 438 173 480M187 369Q257 429 198 470");
  cap(166, 357, 0.56, 0.28, blue, moss);
  fill(lime, "M432 479Q464 422 543 381L564 392Q504 427 499 480Z");
  line(moss, 2, "M460 470Q485 423 549 390M480 470Q505 422 556 392");
  cap(548, 365, 0.66, -0.35, gold, moss);

  // Foreground fronds bleed through the lower crop.
  for (const [x, y, tilt, color] of [
    [62, 505, -0.37, mint],
    [53, 490, 0.35, lime],
    [258, 506, 0.77, lime],
    [627, 497, -0.44, blue],
    [621, 510, 0.67, mint],
  ] as const) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(tilt);
    fill(color, "M0 0Q-59 -68 0 -127Q57 -64 0 0Z");
    line(moss, 2, "M0 0V-113M0 -40L-21 -71M0 -56L19 -85M0 -69L-15 -92M0 -30L18 -56");
    ctx.restore();
  }

  shoots.forEach(([x, y, u, v, endX, endY], i) => {
    const color = colors[i]!;
    const progress = i === active ? pulse : 0;
    if (progress > 0 && progress < 1) {
      for (let j = 0; j < 10; j++) {
        const t = Math.max(0, progress - j * 0.018);
        const s = 1 - t;
        spot(
          j === 0 ? paper : color,
          s * s * x + 2 * s * t * u + t * t * endX,
          s * s * y + 2 * s * t * v + t * t * endY,
          7 - j * 0.65,
        );
      }
    }
    ctx.save();
    ctx.translate(endX, endY);
    const bloom = Math.min(1, progress * 1.5);
    const radius = 14 + 15 * bloom;
    spot(color, 0, 0, radius);
    if (bloom < 1) {
      ctx.save();
      ctx.rotate(i * 1.8 + remaining);
      ctx.scale(1 - bloom, 1 - bloom);
      spot(moss, 0, 0, 5, 10, 0.45);
      spot(paper, -1, -2, 2.5, 5, 0.45);
      line(color, 2, "M-19 4Q-23 -15 -4 -20M19 -4Q23 15 4 20");
      ctx.restore();
    }
    if (bloom > 0) {
      ctx.scale(bloom, bloom);
      line(moss, 2.6, symbols[i]!);
    }
    ctx.restore();
  });
  ctx.restore();
}
