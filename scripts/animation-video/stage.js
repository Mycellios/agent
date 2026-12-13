// Browser-side animation: every frame is a pure function of time, so a render is repeatable.
// Four reviewed styles, each with three motifs; a scene's motif and details come from its index
// and a hash of its title. Nothing here reads the network or the page.
'use strict';
const c = document.getElementById('c');
let g = c.getContext('2d');
const mainCtx = g;
const off = document.createElement('canvas');
const offCtx = off.getContext('2d');
const off2 = document.createElement('canvas');
const off2Ctx = off2.getContext('2d');
const acc = document.createElement('canvas');
const accCtx = acc.getContext('2d');
let L = null, W = 1080, H = 1920, S = 1, plan = null, scenes = [], style = null;

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const eo = (t) => 1 - Math.pow(1 - clamp(t), 3);
const eio = (t) => { t = clamp(t); return t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
const eb = (t) => { const x = clamp(t) - 1; return 1 + 2.70158 * x * x * x + 1.70158 * x * x; }; // ease-out with a small overshoot
const rnd = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const hash = (text) => { let h = 2166136261; for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 16777619); return (h >>> 0) % 100000; };
const font = (px, weight, face, italic) => { g.font = `${italic ? 'italic ' : ''}${weight} ${Math.round(px)}px ${face}, sans-serif`; };

// ---------- shared text ----------
let textLayout;
function prepareText(scene) {
  const {title, titlePx, titleHeight, caption, captionPx} = L.col;
  const measure = (text) => g.measureText(text).width;
  scene.heading = textLayout.fitTitle(scene.title, {width: title, height: titleHeight, size: titlePx}, (px) => {
    font(px, style.titleWeight, style.title);
    return measure;
  });
  font(captionPx, 800, style.sans);
  scene.space = measure(' ') + captionPx * .10;
  scene.chunks = plan.subtitles === false ? [] : textLayout.planCaptions(scene, caption * .91, measure, scene.space);
}

function headline(sc, t, ink) {
  const {lines, px, lineHeight} = sc.heading;
  const step = Math.min(.105, .62 / sc.title.split(/\s+/).length);
  const firstY = L.col.titleCenter + px * .34 - (lines.length - 1) * lineHeight / 2;
  g.save(); font(px, style.titleWeight, style.title);
  g.textBaseline = 'alphabetic'; g.fillStyle = ink; g.textAlign = 'left';
  let k = 0;
  lines.forEach((line, li) => {
    let x = L.col.cx - g.measureText(line).width / 2;
    for (const word of line.split(' ')) {
      const p = (t - .18 - k++ * step) / .52;
      g.globalAlpha = eo(p * 1.4);
      g.fillText(word, x, firstY + li * lineHeight + (1 - eb(p)) * px * .3);
      x += g.measureText(word + ' ').width;
    }
  });
  g.restore();
}

function chapter(i, t, ink) {
  if (scenes.length < 2) return;
  const cx = L.col.cx, y = L.counterY * S, half = 94 * S, alpha = eo(t / .55);
  g.save(); g.globalAlpha = alpha; g.fillStyle = ink; font(29 * S, 700, style.sans);
  g.textBaseline = 'middle'; g.textAlign = 'right';
  g.fillText(String(i + 1).padStart(2, '0'), cx - half - 25 * S, y);
  g.textAlign = 'left'; g.globalAlpha *= .72;
  g.fillText(String(scenes.length).padStart(2, '0'), cx + half + 25 * S, y);
  g.globalAlpha = alpha * .23;
  g.fillRect(cx - half, y - 2 * S, 2 * half, 4 * S);
  g.globalAlpha = alpha;
  g.fillRect(cx - half, y - 2 * S, 2 * half * (i + clamp(t / scenes[i].dur)) / scenes.length, 4 * S);
  g.restore();
}

function subtitles(scene, t, st) {
  const chunk = scene.chunks.find((c) => t >= c.start && t < c.end);
  if (!chunk) return;
  const px = L.col.captionPx, lh = px * 1.2;
  const bottom = H - L.capBottom * S;
  g.save(); font(px, 800, st.sans);
  g.textBaseline = 'alphabetic'; g.lineJoin = 'round'; g.textAlign = 'left';
  g.globalAlpha *= eo((t - scene.lead + .04) / .12) * eo((scene.chunks.at(-1).end - t) / .2);
  chunk.rows.forEach((row, li) => {
    let x = L.col.cx - row.width / 2;
    const y = bottom - (chunk.rows.length - 1 - li) * lh;
    row.words.forEach(({word, start, end, size}) => {
      const live = t >= start && t < end;
      const pop = live ? 1.02 + .06 * (1 - eo((t - start) / .2)) : 1;
      g.save(); g.translate(x + size / 2, y - px * .3); g.scale(pop, pop);
      if (st.sub.out) {
        g.lineWidth = px * .11; g.strokeStyle = st.sub.out; g.strokeText(word, -size / 2, px * .3);
      }
      g.fillStyle = live ? st.sub.hot : t >= end ? st.sub.ink : st.sub.dim; g.fillText(word, -size / 2, px * .3);
      g.restore();
      x += size + scene.space;
    });
  });
  g.restore();
}

// ---------- tiny 3D (painter's algorithm, one light) ----------
function cubeFaces(cx, cy, cz, s) {
  const v = []; for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) v.push([cx + x * s, cy + y * s, cz + z * s]);
  const f = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  return f.map((idx) => idx.map((i) => v[i]));
}
function turn(p, ax, ay) {
  let [x, y, z] = p; let c1 = Math.cos(ay), s1 = Math.sin(ay);
  [x, z] = [x * c1 + z * s1, -x * s1 + z * c1]; c1 = Math.cos(ax); s1 = Math.sin(ax);
  [y, z] = [y * c1 - z * s1, y * s1 + z * c1]; return [x, y, z];
}
function drawFaces(faces, ox, oy, focal, base) {
  const light = [-.4, -.7, -.6]; const out = [];
  for (const face of faces) {
    const [a, b, d] = face; const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...n) || 1; n = n.map((q) => q / len);
    const mid = face.reduce((s, p) => [s[0] + p[0] / face.length, s[1] + p[1] / face.length, s[2] + p[2] / face.length], [0, 0, 0]);
    if (n[0] * mid[0] + n[1] * mid[1] + n[2] * (mid[2] - 0) > 0) continue; // faces turned away
    const shade = .55 + .6 * Math.max(0, -(n[0] * light[0] + n[1] * light[1] + n[2] * light[2]));
    out.push({face, z: mid[2], shade});
  }
  out.sort((p, q) => q.z - p.z);
  for (const {face, shade} of out) {
    g.beginPath(); face.forEach((p, i) => { const k = 2 * focal / (focal + p[2]); (i ? g.lineTo : g.moveTo).call(g, ox + p[0] * k, oy + p[1] * k); }); g.closePath();
    g.fillStyle = `rgb(${Math.min(255, Math.round(base[0] * shade))},${Math.min(255, Math.round(base[1] * shade))},${Math.min(255, Math.round(base[2] * shade))})`; g.fill();
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2 * S; g.stroke();
  }
}


// ---------- layout and illustrations ----------
// One place decides where the counter, title, picture and caption sit, per format.
function layout() {
  // Keep the title, picture and two lines of captions in distinct safe areas.
  const tall = H / W > 1.3, wide = W / H > 1.3, captions = plan.subtitles !== false;
  const full = {cx: W / 2, title: W - 150 * S, caption: W - 180 * S};
  if (tall) return {
    counterY: 177, capBottom: 330,
    col: {...full, titleCenter: 345 * S, titlePx: 104 * S, titleHeight: 224 * S, captionPx: 74 * S},
    art: {cx: W / 2, cy: (captions ? 947 : 1000) * S, side: (captions ? 844 : 950) * S},
  };
  // Let a landscape illustration use the full height. Keep the words together beside it.
  if (wide) return {
    counterY: captions ? 230 : 285, capBottom: 276,
    col: {cx: (W + H) / 2, title: W - H - 140 * S, titleCenter: (captions ? 455 : 552) * S,
      titlePx: 106 * S, titleHeight: 324 * S, caption: W - H - 132 * S, captionPx: 52 * S},
    art: {cx: H / 2, cy: H / 2, side: H, bleed: true},
  };
  return {
    counterY: 58, capBottom: 60,
    col: {...full, titleCenter: 168 * S, titlePx: 78 * S, titleHeight: 144 * S, captionPx: 58 * S},
    art: {cx: W / 2, cy: 565 * S, side: 560 * S},
  };
}
// The SVG is drawn once into a bitmap a little larger than its frame (it is pushed in slowly),
// so frames only scale a bitmap and never rasterise vectors again.
async function rasterize(svg, side) {
  const px = Math.min(1400, Math.ceil(side * 1.12));
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  const bitmap = document.createElement('canvas'); bitmap.width = bitmap.height = px;
  bitmap.getContext('2d').drawImage(img, 0, 0, px, px);
  return bitmap;
}
function drawArt(sc, t, st) {
  const {cx, cy, side, bleed} = L.art, x = cx - side / 2, y = cy - side / 2, r = bleed ? 0 : st.artRadius * S;
  const a = eo(t / .7), cam = camera(sc, t);
  g.save();
  if (!bleed) {
    g.globalAlpha *= a; g.translate(0, (1 - a) * 46 * S);
    st.frameBack(x, y, side, r, sc);
  }
  g.save(); g.beginPath(); g.roundRect(x, y, side, side, r); g.clip();
  g.fillStyle = st.artBackdrop; g.fillRect(x, y, side, side);
  const layers = sc.artLayers, n = layers.length, drift = Math.sin(t * .55 + sc.seed) * side * .006;
  if (sc.three) { renderThree(sc, t, cam); g.drawImage(tr.canvas, x, y, side, side); }
  else layers.forEach((bitmap, k) => {
    // Far layers move less than near ones; a lone picture moves as one.
    const d = n > 1 ? k / (n - 1) : .5, size = side * 1.05 * cam.zoom * (1 + .03 * (d - .5)), room = (size - side) / 2;
    const dx = clamp(-cam.fx * size * (.65 + .7 * d) + drift * (1 + d), -room, room), dy = clamp(-cam.fy * size * (.65 + .7 * d) - drift * .4, -room, room);
    g.drawImage(bitmap, x - room + dx, y - room + dy, size, size);
  });
  g.restore();
  if (!bleed) st.frameFront(x, y, side, r, sc);
  g.restore();
}
// Soft out-of-focus lights drifting in front of the picture (depth of field), finish only. One
// blurred disc is painted once per colour and then only moved, so frames never run a blur filter.
const discs = new Map();
function disc(color) {
  if (discs.has(color)) return discs.get(color);
  const size = Math.round(256 * Math.max(1, S)), sprite = document.createElement('canvas'); sprite.width = sprite.height = size;
  const k = sprite.getContext('2d'); k.filter = `blur(${Math.round(size * .09)}px)`; k.fillStyle = color;
  k.beginPath(); k.arc(size / 2, size / 2, size * .3, 0, 7); k.fill();
  discs.set(color, sprite); return sprite;
}
function bokeh(t, sc, color) {
  const sprite = disc(color); g.save();
  for (let i = 0; i < 6; i++) {
    const x = ((rnd(i + sc.seed * .01) * W * 1.3 + t * (9 + rnd(i + 4) * 12) * S) % (W * 1.3)) - W * .15;
    const y = ((rnd(i * 5 + 2 + sc.seed * .01) * H * 1.2 - t * (14 + rnd(i + 7) * 16) * S) % (H * 1.2) + H * 1.2) % (H * 1.2) - H * .1;
    const size = (170 + rnd(i + 3) * 230) * S;
    g.globalAlpha = .10 + .06 * Math.sin(t * .8 + i * 2); g.drawImage(sprite, x - size / 2, y - size / 2, size, size);
  }
  g.restore();
}
function dust(t, sc, color, alpha, count = 22) {
  g.save(); g.fillStyle = color; g.globalAlpha = g.globalAlpha * alpha;
  for (let i = 0; i < count; i++) {
    const x = ((rnd(i + sc.seed) * W * 1.2 + t * (6 + rnd(i + 5) * 14) * S) % (W * 1.2)) - W * .1;
    const y = ((rnd(i * 3 + sc.seed + 1) * H - t * (10 + rnd(i + 8) * 22) * S) % H + H) % H;
    g.beginPath(); g.arc(x, y, (3 + rnd(i + 2) * 9) * S, 0, 7); g.fill();
  }
  g.restore();
}

// ---------- camera ----------
// Every few seconds of narration the view cuts to a new framing with a quick punch-in (an
// overshooting move), as short-form channels do to keep the picture changing; between cuts it
// pushes in slowly. Pictures with depth layers also shift layer by layer during the cuts.
const CAMERA = [{z: 1, fx: 0, fy: 0}, {z: 1.42, fx: -.1, fy: -.08}, {z: 1.26, fx: .12, fy: .05}, {z: 1.55, fx: .02, fy: .1}, {z: 1.18, fx: -.07, fy: .1}, {z: 1.36, fx: .09, fy: -.09}];
function planBeats(sc) {
  const n = Math.max(1, Math.round(sc.speech / 2.4)), beats = [{start: 0, ...CAMERA[0]}];
  for (let k = 1; k < n; k++) beats.push({start: sc.lead + sc.speech * k / n, ...CAMERA[1 + (sc.seed + k) % (CAMERA.length - 1)]});
  beats.forEach((beat, i) => { beat.end = i + 1 < beats.length ? beats[i + 1].start : sc.dur; });
  return beats;
}
const lerp = (a, b, k) => a + (b - a) * k;
function camera(sc, t) {
  let i = 0; while (i + 1 < sc.beats.length && t >= sc.beats[i + 1].start) i++;
  const cur = sc.beats[i], prev = sc.beats[Math.max(0, i - 1)];
  const u = clamp((t - cur.start) / Math.max(.5, cur.end - cur.start)), k = i ? eb((t - cur.start) / .45) : 1;
  const was = i ? 1.05 : 1; // the previous framing ended after its own slow push
  return {zoom: lerp(prev.z * was, cur.z * (1 + .05 * u), k), fx: lerp(prev.fx, cur.fx, k), fy: lerp(prev.fy, cur.fy, k)};
}

// ---------- Three.js: real perspective for the picture window ----------
// The window (the framed square) is rendered by Three.js into its own canvas and drawn into the
// 2D stage. A picture's depth layers become textured planes at different distances under a
// perspective camera (true parallax and dolly), with floating light motes between them; in the
// 3D style a picture-less scene gets lit meshes instead of the flat motifs. If WebGL is not
// available the 2D drawing above is used instead; everything is still a pure function of time.
let T3 = null, tr = null;
const Z0 = 16.35; // camera distance at which a plane at depth 0 fills the 10-unit-high view
// Bloom strength per style: neon 3D and noir glow most, flat pastel styles barely.
const makeStyle = (base, look) => ({...STYLE[base], ...((look && look.style) || {}), base});
const BLOOM = {'3d': [.55, .6, .8], noir: [.45, .5, .85], '2d': [.3, .4, .88], cartoon: [.3, .4, .88]};
async function initThree(side, cfg) {
  try {
    T3 = await import('./three.module.js');
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = Math.round(side);
    const renderer = new T3.WebGLRenderer({canvas, antialias: false, alpha: true});
    renderer.setPixelRatio(1); renderer.setSize(canvas.width, canvas.height, false); renderer.setClearColor(0x000000, 0);
    const camera = new T3.PerspectiveCamera(34, 1, .1, 120);
    const mote = document.createElement('canvas'); mote.width = mote.height = 64;
    const m = mote.getContext('2d'); for (let r = 32; r > 0; r -= 2) { m.globalAlpha = .06; m.fillStyle = '#fff'; m.beginPath(); m.arc(32, 32, r, 0, 7); m.fill(); }
    tr = {canvas, renderer, camera, mote: new T3.CanvasTexture(mote), composer: null, env: null};
    // Reflections for the metallic meshes come from a small built-in "room", no files or network.
    try {
      const {RoomEnvironment} = await import('./jsm/environments/RoomEnvironment.js');
      const pmrem = new T3.PMREMGenerator(renderer); tr.env = pmrem.fromScene(new RoomEnvironment(), .04).texture; pmrem.dispose();
    } catch (error) { console.error('three environment skipped', error && error.message); }
    if (cfg.finish) try { // the film finish adds bloom and a slight lens fringe; without the addons the plain render is used
      const [{EffectComposer}, {RenderPass}, {UnrealBloomPass}, {ShaderPass}, {OutputPass}] = await Promise.all([
        import('./jsm/postprocessing/EffectComposer.js'), import('./jsm/postprocessing/RenderPass.js'), import('./jsm/postprocessing/UnrealBloomPass.js'),
        import('./jsm/postprocessing/ShaderPass.js'), import('./jsm/postprocessing/OutputPass.js')]);
      const [strength, radius, threshold] = cfg.look?.bloom || BLOOM[cfg.style] || BLOOM['3d'];
      const composer = new EffectComposer(renderer); composer.setPixelRatio(1); composer.setSize(canvas.width, canvas.height);
      const pass = new RenderPass(new T3.Scene(), camera); composer.addPass(pass);
      composer.addPass(new UnrealBloomPass(new T3.Vector2(canvas.width / 2, canvas.height / 2), strength, radius, threshold));
      composer.addPass(new ShaderPass({
        uniforms: {tDiffuse: {value: null}, amount: {value: .0022}},
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'uniform sampler2D tDiffuse; uniform float amount; varying vec2 vUv; void main(){ vec2 d = (vUv - .5); float k = dot(d, d) * amount * 14.0; vec4 c = texture2D(tDiffuse, vUv); c.r = texture2D(tDiffuse, vUv + d * k).r; c.b = texture2D(tDiffuse, vUv - d * k).b; gl_FragColor = c; }',
      }));
      composer.addPass(new OutputPass());
      tr.composer = {composer, pass};
    } catch (error) { console.error('three bloom skipped', error && error.message); tr.composer = null; }
    // One renderer lives until the page closes: every render is its own browser, so nothing else is disposed.
  } catch (error) { console.error('three init failed', error && error.message); try { tr && tr.renderer.dispose(); } catch {} T3 = null; tr = null; }
}
function motes(sc, color) {
  const n = 70, pos = new Float32Array(n * 3), base = [];
  for (let i = 0; i < n; i++) base.push({x: (rnd(i + sc.seed * .01) - .5) * 20, y: rnd(i * 3 + 1 + sc.seed * .01) * 20, z: -6 + rnd(i * 7 + 2) * 9, v: .25 + rnd(i + 11) * .5});
  const geometry = new T3.BufferGeometry(); geometry.setAttribute('position', new T3.BufferAttribute(pos, 3));
  const material = new T3.PointsMaterial({size: .55, map: tr.mote, transparent: true, opacity: .55, depthWrite: false, blending: T3.AdditiveBlending, color, sizeAttenuation: true});
  const points = new T3.Points(geometry, material); points.frustumCulled = false;
  return {points, update(t) { base.forEach((b, i) => { pos[i * 3] = b.x + Math.sin(t * .3 + i) * .6; pos[i * 3 + 1] = ((b.y + t * b.v) % 20) - 10; pos[i * 3 + 2] = b.z; }); geometry.attributes.position.needsUpdate = true; }};
}
function buildPictureScene(sc, bitmaps, mood) {
  const scene = new T3.Scene(), n = bitmaps.length;
  bitmaps.forEach((bitmap, k) => {
    const texture = new T3.CanvasTexture(bitmap); texture.colorSpace = T3.SRGBColorSpace; texture.anisotropy = 4;
    // Each plane is the size at which its content lines up with the flat picture at rest, plus a
    // margin whose texture coordinates run past the image: clamped edges extend the backdrop so
    // the camera can move without ever showing a gap.
    const z = n > 1 ? (k - (n - 1)) * 1.7 + 1.3 : 0, size = 10 * (Z0 - z) / Z0, pad = 1.35;
    texture.wrapS = texture.wrapT = T3.ClampToEdgeWrapping;
    const geometry = new T3.PlaneGeometry(size * pad, size * pad), uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getX(i) - .5) * pad + .5, (uv.getY(i) - .5) * pad + .5);
    const plane = new T3.Mesh(geometry, new T3.MeshBasicMaterial({map: texture, transparent: k > 0, depthWrite: false}));
    plane.position.z = z; plane.renderOrder = k; scene.add(plane);
  });
  const dust = motes(sc, mood); scene.add(dust.points);
  return {scene, update: dust.update, focus: -3};
}
function hexColor(h) { return new T3.Color(h); }
const MOTIFS = 6;
function buildMotifScene(sc, index) {
  const scene = new T3.Scene(), col = sc.pal, group = new T3.Group(); scene.add(group);
  scene.environment = tr.env; scene.environmentIntensity = .9;
  scene.add(new T3.AmbientLight(0xffffff, .5)); const sunlight = new T3.DirectionalLight(0xffffff, 2.2); sunlight.position.set(-4, 6, 8); scene.add(sunlight);
  const glow = new T3.PointLight(hexColor(col[3]), 30, 30); glow.position.set(3, -2, 5); scene.add(glow);
  const chrome = (hex, rough = .2) => new T3.MeshPhysicalMaterial({color: hexColor(hex), metalness: .9, roughness: rough, clearcoat: 1, clearcoatRoughness: .1, flatShading: true, envMapIntensity: 1.2});
  const neon = (hex, power = 2.4) => new T3.MeshStandardMaterial({color: hexColor(hex), emissive: hexColor(hex), emissiveIntensity: power});
  let update;
  if (index === 0) { // chrome crystal in two neon rings
    const crystal = new T3.Mesh(new T3.IcosahedronGeometry(1.8, 1), chrome(col[1])); group.add(crystal);
    const rings = [0, 1].map((i) => { const ring = new T3.Mesh(new T3.TorusGeometry(2.8 + i * .6, .07, 12, 120), neon(col[3])); group.add(ring); return ring; });
    update = (t) => { crystal.rotation.set(t * .5, t * .8, 0); rings[0].rotation.set(1.2 + t * .3, t * .5, 0); rings[1].rotation.set(.3, 1 + t * .4, t * .2); };
  } else if (index === 1) { // chrome cubes circling a glowing core
    const core = new T3.Mesh(new T3.SphereGeometry(1, 28, 20), neon(col[3], 1.1)); group.add(core);
    const cubes = Array.from({length: 12}, (_, i) => { const cube = new T3.Mesh(new T3.BoxGeometry(.7, .7, .7), chrome(col[1 + (i % 2) * 2], .4)); group.add(cube); return cube; });
    update = (t) => cubes.forEach((cube, i) => { const a = t * .7 + i * Math.PI / 6; cube.position.set(Math.cos(a) * 2.7, Math.sin(a * 2) * .8, Math.sin(a) * 2.7); cube.rotation.set(t + i, t * .7, 0); });
  } else if (index === 2) { // iridescent torus knot with a glowing wire shell
    const knot = new T3.Mesh(new T3.TorusKnotGeometry(1.7, .52, 160, 20), new T3.MeshPhysicalMaterial({color: hexColor(col[1]), metalness: .55, roughness: .15, iridescence: 1, iridescenceIOR: 1.7, clearcoat: 1, envMapIntensity: 1.2})); group.add(knot);
    const wire = new T3.Mesh(new T3.TorusKnotGeometry(1.7, .62, 70, 8), new T3.MeshBasicMaterial({color: hexColor(col[3]), wireframe: true, transparent: true, opacity: .5})); group.add(wire);
    update = (t) => { group.rotation.set(t * .4, t * .6, 0); };
  } else if (index === 3) { // spiral galaxy of light points
    const n = 5200, pos = new Float32Array(n * 3), colors = new Float32Array(n * 3), a = hexColor(col[1]), b = hexColor(col[3]), mix = new T3.Color();
    for (let i = 0; i < n; i++) {
      const arm = i % 3, r = Math.pow(rnd(i * 2 + sc.seed * .01), .7) * 4.4, ang = r * 1.5 + arm * 2.094 + (rnd(i + 9) - .5) * .5 / (.3 + r * .25);
      pos[i * 3] = Math.cos(ang) * r; pos[i * 3 + 1] = (rnd(i * 5 + 3) - .5) * .5 * (1 - r / 5); pos[i * 3 + 2] = Math.sin(ang) * r;
      mix.copy(a).lerp(b, r / 4.4); colors[i * 3] = mix.r; colors[i * 3 + 1] = mix.g; colors[i * 3 + 2] = mix.b;
    }
    const geometry = new T3.BufferGeometry(); geometry.setAttribute('position', new T3.BufferAttribute(pos, 3)); geometry.setAttribute('color', new T3.BufferAttribute(colors, 3));
    const galaxy = new T3.Points(geometry, new T3.PointsMaterial({size: .11, map: tr.mote, vertexColors: true, transparent: true, depthWrite: false, blending: T3.AdditiveBlending, sizeAttenuation: true}));
    const core = new T3.Mesh(new T3.SphereGeometry(.45, 20, 14), neon(col[3], 3.2)); group.add(galaxy, core); group.rotation.x = .9;
    update = (t) => { galaxy.rotation.y = t * .25; };
  } else if (index === 4) { // synthwave terrain under a glowing sun
    const N = 44, terrain = new T3.Mesh(new T3.PlaneGeometry(16, 12, N, N), new T3.MeshBasicMaterial({color: hexColor(col[3]), wireframe: true}));
    terrain.rotation.x = -1.2; terrain.position.set(0, -1.7, -1);
    const sunDisc = new T3.Mesh(new T3.CircleGeometry(2.3, 48), new T3.MeshBasicMaterial({color: 0xff4f9a})); sunDisc.position.set(0, 1, -7);
    const sunCore = new T3.Mesh(new T3.CircleGeometry(1.4, 48), new T3.MeshBasicMaterial({color: 0xffc15e})); sunCore.position.set(0, 1, -6.9);
    group.add(sunDisc, sunCore, terrain); const pts = terrain.geometry.attributes.position;
    update = (t) => { for (let i = 0; i < pts.count; i++) { const x = pts.getX(i), y = pts.getY(i); pts.setZ(i, Math.max(0, Math.abs(x) - 1.3) * (Math.sin(y * .9 - t * 1.6) * .5 + .6) * .55); } pts.needsUpdate = true; };
  } else { // an atom: glowing nucleus, orbits and electrons
    const nucleus = new T3.Mesh(new T3.SphereGeometry(.75, 28, 20), chrome(col[1], .15)); group.add(nucleus);
    const orbits = [0, 1, 2].map((i) => { const holder = new T3.Group(); holder.rotation.set(i * 1.05, i * .6, 0); const ring = new T3.Mesh(new T3.TorusGeometry(2.7, .03, 8, 140), neon(col[3], 1.6)); const electron = new T3.Mesh(new T3.SphereGeometry(.16, 16, 12), neon('#ffffff', 1.6)); holder.add(ring, electron); group.add(holder); return {holder, electron}; });
    update = (t) => orbits.forEach(({holder, electron}, i) => { const a = t * (1.4 + i * .3) + i * 2; electron.position.set(Math.cos(a) * 2.7, Math.sin(a) * 2.7, 0); holder.rotation.z = t * .12 * (i + 1); });
  }
  const dust = motes(sc, 0xffffff); scene.add(dust.points);
  return {scene, update: (t) => { update(t); dust.update(t); }, focus: 0, bloom: true};
}
function renderThree(sc, t, cam) {
  const {camera, renderer} = tr, k = sc.three;
  k.update(t);
  // A faint hand-held sway (a sum of slow sines, so every frame is still a function of time).
  const shake = plan.finish ? .05 : 0, sx = (Math.sin(t * 1.3 + sc.seed) + .6 * Math.sin(t * 2.9)) * shake, sy = (Math.cos(t * 1.1) + .6 * Math.sin(t * 3.3 + 1)) * shake;
  camera.position.set(cam.fx * 9 + Math.sin(t * .35 + sc.seed) * .35 + sx, -cam.fy * 9 + Math.cos(t * .3) * .2 + sy, Z0 / cam.zoom);
  camera.lookAt(camera.position.x * .55, camera.position.y * .55, k.focus); camera.updateMatrixWorld();
  if (tr.composer && k.bloom) { tr.composer.pass.scene = k.scene; tr.composer.composer.render(); } else renderer.render(k.scene, camera);
}

// ---------- styles ----------
const STYLE = {
  '2d': {
    sans: 'Sans', title: 'Sans', titleWeight: 800, ink: '#1d2433', captionBox: '#1d2433', captionInk: '#cfd6e4', captionHot: '#ffffff', captionAlpha: .92, captionRadius: 22,
    palettes: [['#f4e9d8', '#e76f51', '#2a9d8f', '#264653'], ['#e8f1f2', '#f4a261', '#2a6f97', '#1b3a4b'], ['#f6e8ea', '#d1495b', '#edae49', '#30638e'], ['#ebf2e3', '#6a994e', '#bc4749', '#386641']],
    music: {root: 196, kind: 'warm'}, sub: {ink: '#1d2433', dim: '#1d2433', hot: '#a4351f'}, bokeh: '#ffffff',
    artRadius: 54, artBackdrop: '#fffaf0',
    frameBack(x, y, s, r, sc) { g.fillStyle = sc.pal[3]; g.beginPath(); g.roundRect(x + 16 * S, y + 18 * S, s, s, r); g.fill(); },
    frameFront() {},
    bg(t, sc) { g.fillStyle = sc.pal[0]; g.fillRect(0, 0, W, H); dust(t, sc, sc.pal[1], .16); },
    motifs: [
      (t, sc, cx, cy, R) => { // breathing rings with orbiting dots
        for (let i = 4; i >= 0; i--) { g.fillStyle = sc.pal[1 + (i % 3)]; g.beginPath(); g.arc(cx, cy, R * (.35 + i * .17) * (1 + .04 * Math.sin(t * 2 + i)), 0, 7); g.fill(); }
        for (let k = 0; k < 5; k++) { const a = t * (.6 + k * .15) + k * 1.3; g.fillStyle = sc.pal[3]; g.beginPath(); g.arc(cx + Math.cos(a) * R * 1.15, cy + Math.sin(a) * R * 1.15, R * .09, 0, 7); g.fill(); }
      },
      (t, sc, cx, cy, R) => { // sliding hills inside a rounded window
        g.save(); g.beginPath(); g.roundRect(cx - R * 1.3, cy - R * 1.2, R * 2.6, R * 2.4, R * .3); g.clip();
        g.fillStyle = sc.pal[0] === '#f4e9d8' ? '#fff6e6' : 'rgba(255,255,255,.55)'; g.fillRect(cx - R * 1.3, cy - R * 1.2, R * 2.6, R * 2.4);
        for (let b = 0; b < 4; b++) { g.fillStyle = sc.pal[1 + (b % 3)]; g.beginPath(); g.moveTo(cx - R * 1.6, cy + R * 1.1);
          for (let x = -R * 1.6; x <= R * 1.6; x += 12 * S) g.lineTo(cx + x, cy + R * (.9 - b * .3) - Math.sin((x / R) * 2 + t * (.8 + b * .3) + b * 2) * R * .22);
          g.lineTo(cx + R * 1.6, cy + R * 1.1); g.fill(); }
        g.fillStyle = sc.pal[3]; g.beginPath(); g.arc(cx + R * .7, cy - R * .8 + Math.sin(t) * 10 * S, R * .28, 0, 7); g.fill(); g.restore();
      },
      (t, sc, cx, cy, R) => { // popping grid
        const n = 5, cell = R * 2 / n;
        for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const e = eo(t * 1.4 - (i + j) * .12), w = Math.sin(t * 2 + i * .8 + j * .8);
          g.fillStyle = sc.pal[1 + ((i + j) % 3)]; const s = cell * .82 * e * (.85 + .15 * w);
          g.beginPath(); g.roundRect(cx - R + i * cell + (cell - s) / 2, cy - R + j * cell + (cell - s) / 2, s, s, s * .22); g.fill(); }
      },
    ],
    over() {},
  },
  '3d': {
    sans: 'Sans', title: 'Sans', titleWeight: 700, ink: '#eaf0fb', captionBox: '#0d1424', captionInk: '#b8c4dd', captionHot: '#ffffff', captionAlpha: .85, captionRadius: 18,
    palettes: [['#101a33', '#5b8def', '#e8eef9', '#7ad7c2'], ['#1a1030', '#c77dff', '#f1e9ff', '#ff9f68'], ['#0e2a2a', '#3ddc97', '#e6fff4', '#5b8def'], ['#2a1414', '#ff6b6b', '#ffeaea', '#ffd166']],
    music: {root: 110, kind: 'pad'}, sub: {ink: '#ffffff', dim: '#ffffff', hot: '#7ad7c2', out: '#0d1424'}, bokeh: '#9bb8ff',
    artRadius: 30, artBackdrop: '#0a1020',
    frameBack(x, y, s, r, sc) { g.fillStyle = sc.pal[1]; g.globalAlpha = g.globalAlpha * .18; g.beginPath(); g.roundRect(x - 22 * S, y - 22 * S, s + 44 * S, s + 44 * S, r + 22 * S); g.fill(); g.globalAlpha = g.globalAlpha / .18; },
    frameFront(x, y, s, r, sc) { g.strokeStyle = sc.pal[1]; g.lineWidth = 4 * S; g.beginPath(); g.roundRect(x, y, s, s, r); g.stroke(); },
    bg(t, sc) {
      g.fillStyle = sc.pal[0]; g.fillRect(0, 0, W, H); dust(t, sc, '#ffffff', .22, 28);
      g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = 2 * S; const horizon = H * .62;
      for (let i = 0; i < 14; i++) { const y = horizon + Math.pow((i + (t * .8 % 1)) / 14, 2) * (H - horizon); g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
      for (let i = -10; i <= 10; i++) { g.beginPath(); g.moveTo(W / 2 + i * 40 * S, horizon); g.lineTo(W / 2 + i * 220 * S, H); g.stroke(); }
    },
    motifs: [
      (t, sc, cx, cy, R) => { const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
        drawFaces(cubeFaces(0, 0, 0, R * .55).map((f) => f.map((p) => turn(p, t * .7, t * 1.1))).map((f) => f.map((p) => [p[0], p[1], p[2] + R * 3])), cx, cy, R * 3, hex(sc.pal[1])); },
      (t, sc, cx, cy, R) => { const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); let faces = [];
        for (let k = 0; k < 8; k++) { const a = t * .9 + k * Math.PI / 4; faces = faces.concat(cubeFaces(Math.cos(a) * R, Math.sin(a * 2) * R * .25, Math.sin(a) * R, R * .26).map((f) => f.map((p) => turn(p, .35, t * .3)).map((p) => [p[0], p[1], p[2] + R * 3.2]))); }
        drawFaces(faces, cx, cy, R * 3.2, hex(sc.pal[3])); },
      (t, sc, cx, cy, R) => { const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); // spinning octahedron
        const v = [[0, -1, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1], [0, 1, 0]].map((p) => p.map((q) => q * R * .85));
        const tris = [[0, 2, 1], [0, 3, 2], [0, 4, 3], [0, 1, 4], [5, 1, 2], [5, 2, 3], [5, 3, 4], [5, 4, 1]];
        const faces = tris.map((idx) => idx.map((i) => turn(v[i], t * .5, t * .9)).map((p) => [p[0], p[1], p[2] + R * 3]));
        drawFaces(faces, cx, cy, R * 3, hex(sc.pal[1])); },
    ],
    over() {},
  },
  cartoon: {
    sans: 'Sans', title: 'Sans', titleWeight: 800, ink: '#111', captionBox: '#fff', captionInk: '#222', captionHot: '#e63946', captionAlpha: 1, captionRadius: 30,
    palettes: [['#ffd166', '#ef476f', '#06d6a0', '#118ab2'], ['#9bf6ff', '#ffadad', '#fdffb6', '#bdb2ff'], ['#caffbf', '#ffc6ff', '#ffd6a5', '#a0c4ff'], ['#ffadad', '#fdffb6', '#9bf6ff', '#caffbf']],
    music: {root: 261.6, kind: 'bounce'}, sub: {ink: '#ffffff', dim: '#ffffff', hot: '#ef476f', out: '#111111'}, bokeh: '#ffffff',
    artRadius: 44, artBackdrop: '#ffffff',
    frameBack(x, y, s, r) { g.fillStyle = '#111'; g.beginPath(); g.roundRect(x + 18 * S, y + 20 * S, s, s, r); g.fill(); },
    frameFront(x, y, s, r) { g.strokeStyle = '#111'; g.lineWidth = 11 * S; g.beginPath(); g.roundRect(x, y, s, s, r); g.stroke(); },
    outline() { g.lineWidth = 9 * S; g.strokeStyle = '#111'; g.lineJoin = 'round'; },
    bg(t, sc) {
      g.fillStyle = sc.pal[0]; g.fillRect(0, 0, W, H); g.fillStyle = 'rgba(0,0,0,.07)';
      const d = 46 * S; for (let y = 0; y < H; y += d) for (let x = ((y / d) % 2) * d / 2; x < W; x += d) { g.beginPath(); g.arc(x, y, d * .22, 0, 7); g.fill(); }
    },
    motifs: [
      function (t, sc, cx, cy, R) { // bouncing blob
        const b = Math.abs(Math.sin(t * 3)), sq = 1 + (1 - b) * .18 - b * .06, y = cy + R * .5 - b * R * .9;
        g.save(); g.translate(cx, y); g.scale(1 / sq, sq); STYLE.cartoon.outline();
        g.fillStyle = sc.pal[1]; g.beginPath(); g.ellipse(0, 0, R * .75, R * .7, 0, 0, 7); g.fill(); g.stroke();
        const blink = (t % 2.4) > 2.25 ? .12 : 1;
        for (const s of [-1, 1]) { g.fillStyle = '#fff'; g.beginPath(); g.ellipse(s * R * .27, -R * .15, R * .17, R * .2 * blink, 0, 0, 7); g.fill(); g.stroke(); g.fillStyle = '#111'; g.beginPath(); g.arc(s * R * .27 + Math.sin(t) * 6 * S, -R * .12, R * .07, 0, 7); g.fill(); }
        g.beginPath(); g.arc(0, R * .1, R * .32, .15 * Math.PI, .85 * Math.PI); g.stroke(); g.restore();
        g.fillStyle = 'rgba(0,0,0,.18)'; g.beginPath(); g.ellipse(cx, cy + R * 1.2, R * (.7 - b * .25), R * .1, 0, 0, 7); g.fill();
      },
      function (t, sc, cx, cy, R) { // smiling sun and clouds
        STYLE.cartoon.outline(); g.save(); g.translate(cx, cy); g.rotate(t * .4);
        g.fillStyle = sc.pal[2]; for (let i = 0; i < 12; i++) { g.rotate(Math.PI / 6); g.beginPath(); g.moveTo(R * .75, -R * .1); g.lineTo(R * 1.1, 0); g.lineTo(R * .75, R * .1); g.closePath(); g.fill(); g.stroke(); } g.restore();
        g.fillStyle = sc.pal[2]; g.beginPath(); g.arc(cx, cy, R * .7, 0, 7); g.fill(); g.stroke();
        g.fillStyle = '#111'; for (const s of [-1, 1]) { g.beginPath(); g.arc(cx + s * R * .22, cy - R * .1, R * .07, 0, 7); g.fill(); }
        g.beginPath(); g.arc(cx, cy + R * .05, R * .3, .1 * Math.PI, .9 * Math.PI); g.stroke();
        for (let k = 0; k < 2; k++) { const x = ((t * 60 * S + k * R * 2.2) % (R * 4.4)) - R * 2.2 + cx; const y = cy + R * (.95 + k * .35); const puffs = [[x, y, R * .22], [x + R * .25, y - R * .08, R * .28], [x + R * .55, y, R * .2]];
          for (const [px, py, pr] of puffs) { g.beginPath(); g.arc(px, py, pr, 0, 7); g.stroke(); }
          g.fillStyle = '#fff'; for (const [px, py, pr] of puffs) { g.beginPath(); g.arc(px, py, pr - 4 * S, 0, 7); g.fill(); } }
      },
      function (t, sc, cx, cy, R) { // starburst and confetti
        STYLE.cartoon.outline(); const pulse = 1 + .05 * Math.sin(t * 6); g.save(); g.translate(cx, cy); g.rotate(Math.sin(t) * .08); g.scale(pulse, pulse);
        g.fillStyle = sc.pal[1]; g.beginPath(); for (let i = 0; i < 20; i++) { const r = i % 2 ? R * .62 : R * 1.05, a = i * Math.PI / 10; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); } g.closePath(); g.fill(); g.stroke(); g.restore();
        for (let i = 0; i < 26; i++) { const x = cx + (rnd(i) - .5) * R * 3, y = cy - R * 1.2 + ((rnd(i + 9) * R * 3 + t * R * (.8 + rnd(i + 3))) % (R * 3)); g.save(); g.translate(x, y); g.rotate(t * 3 + i); g.fillStyle = sc.pal[1 + (i % 3)]; g.fillRect(-9 * S, -5 * S, 18 * S, 10 * S); g.restore(); }
      },
    ],
    over() {},
  },
  noir: {
    sans: 'Serif', title: 'Serif', titleWeight: 800, ink: '#e8dfc9', captionBox: '#000', captionInk: '#bdb39a', captionHot: '#f2e6c4', captionAlpha: .6, captionRadius: 6,
    palettes: [['#0a1220', '#e8dfc9', '#b3202a', '#c9a45c'], ['#07090d', '#e8dfc9', '#b3202a', '#c9a45c']],
    music: {root: 55, kind: 'drone'}, sub: {ink: '#e8dfc9', dim: '#e8dfc9', hot: '#ffffff', out: '#000000'}, bokeh: '#d5a95a',
    artRadius: 6, artBackdrop: '#05070b',
    frameBack(x, y, s) { g.fillStyle = '#000'; g.fillRect(x - 14 * S, y - 14 * S, s + 28 * S, s + 28 * S); },
    frameFront(x, y, s) { g.strokeStyle = 'rgba(232,223,201,.45)'; g.lineWidth = 2 * S; g.strokeRect(x - 14 * S, y - 14 * S, s + 28 * S, s + 28 * S); },
    bg(t, sc) { const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, sc.pal[0]); gr.addColorStop(1, '#020305'); g.fillStyle = gr; g.fillRect(0, 0, W, H); },
    motifs: [
      (t, sc, cx, cy, R) => { // moon over water with a swinging lamp's glow
        g.fillStyle = 'rgba(232,223,201,.12)'; g.beginPath(); g.arc(cx + R * .5, cy - R * .4, R * 1.1, 0, 7); g.fill();
        g.fillStyle = '#ece6cf'; g.beginPath(); g.arc(cx + R * .5, cy - R * .4, R * .38, 0, 7); g.fill();
        g.fillStyle = '#05070b'; g.fillRect(0, cy + R * .45, W, H); g.strokeStyle = 'rgba(236,230,207,.35)'; g.lineWidth = 4 * S;
        for (let i = 0; i < 12; i++) { const y = cy + R * .55 + i * i * 2.4 * S + i * 10 * S, w = R * (.8 - i * .05) + Math.sin(t * 2 + i) * 20 * S; g.beginPath(); g.moveTo(cx + R * .5 - w / 2, y); g.lineTo(cx + R * .5 + w / 2, y); g.stroke(); }
      },
      (t, sc, cx, cy, R) => { // window blinds and a silhouette
        g.fillStyle = '#d5a95a'; g.globalAlpha = .22 + .05 * Math.sin(t * 7); g.fillRect(cx - R * 1.1, cy - R, R * 2.2, R * 2); g.globalAlpha = 1;
        g.fillStyle = '#05070b'; for (let i = 0; i < 9; i++) g.fillRect(cx - R * 1.1, cy - R + i * R * .24 + Math.sin(t + i) * 2, R * 2.2, R * .1);
        g.beginPath(); g.ellipse(cx, cy + R * .1, R * .22, R * .26, 0, 0, 7); g.fill(); g.beginPath(); g.ellipse(cx, cy - R * .12, R * .45, R * .07, 0, 0, 7); g.fill();
        g.beginPath(); g.moveTo(cx - R * .25, cy - R * .12); g.quadraticCurveTo(cx, cy - R * .6, cx + R * .25, cy - R * .12); g.fill();
        g.beginPath(); g.moveTo(cx - R * .8, cy + R); g.lineTo(cx - R * .5, cy + R * .4); g.quadraticCurveTo(cx, cy + R * .3, cx + R * .5, cy + R * .4); g.lineTo(cx + R * .8, cy + R); g.fill();
      },
      (t, sc, cx, cy, R) => { // swinging lamp cone
        const sw = Math.sin(t * 1.4) * .12; g.save(); g.translate(cx, cy - R * 1.3); g.rotate(sw);
        g.strokeStyle = '#2a2f38'; g.lineWidth = 6 * S; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, R * .8); g.stroke();
        const fl = (Math.sin(t * 23) > .82 || Math.sin(t * 9.3) > .96) ? .25 : 1;
        const gr = g.createLinearGradient(0, R * .8, 0, R * 2.6); gr.addColorStop(0, `rgba(255,214,140,${.5 * fl})`); gr.addColorStop(1, 'rgba(255,214,140,0)');
        g.fillStyle = gr; g.beginPath(); g.moveTo(-R * .1, R * .85); g.lineTo(R * .1, R * .85); g.lineTo(R * .9, R * 2.6); g.lineTo(-R * .9, R * 2.6); g.fill();
        g.fillStyle = '#1a1f27'; g.beginPath(); g.moveTo(-R * .2, R * .86); g.quadraticCurveTo(-R * .15, R * .62, 0, R * .6); g.quadraticCurveTo(R * .15, R * .62, R * .2, R * .86); g.fill(); g.restore();
      },
    ],
    over(t, sc) {
      g.save(); g.strokeStyle = 'rgba(190,205,225,.26)'; g.lineWidth = 2 * S; g.beginPath();
      for (let i = 0; i < 150; i++) { const x = (rnd(i) * W * 1.3 + t * 340) % (W * 1.3) - 100, y = ((rnd(i + 999) * H + t * 1800) % (H + 200)) - 100; g.moveTo(x, y); g.lineTo(x - 15 * S, y + 60 * S); } g.stroke(); g.restore();
      const gr = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .3, W / 2, H / 2, Math.max(W, H) * .75); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.85)'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
      g.save(); g.globalAlpha = .07; const f = Math.floor(t * 24); for (let i = 0; i < 450; i++) { g.fillStyle = rnd(i * 7 + f * 13) > .5 ? '#fff' : '#000'; g.fillRect(rnd(i + f) * W, rnd(i * 3 + f * 5) * H, 3 * S, 3 * S); } g.restore();
    },
  },
};

// ---------- scene ----------
function drawScene(i, t) {
  const sc = scenes[i], st = style, seed = sc.seed, a = L.art;
  st.bg(t, sc);
  if (sc.artLayers) drawArt(sc, t, st);
  else if (sc.three) { const {cx, cy, side} = L.art, cam = camera(sc, t); renderThree(sc, t, {...cam, zoom: Math.min(1.25, cam.zoom) * 1.25}); g.drawImage(tr.canvas, cx - side / 2, cy - side / 2, side, side); }
  else { const cam = camera(sc, t), z = Math.min(1.22, cam.zoom); g.save(); g.translate(a.cx, a.cy); g.scale(z, z); g.translate(-a.cx - cam.fx * a.side * .3, -a.cy - cam.fy * a.side * .3); st.motifs[((plan.look && plan.look.pick != null ? plan.look.pick : i + seed)) % st.motifs.length](t, sc, a.cx, a.cy, a.side * .4); g.restore(); }
  st.over(t, sc);
  const ink = st.base === '2d' ? sc.pal[3] : st.ink;
  chapter(i, t, ink);
  headline(sc, t, ink);
  if (plan.subtitles !== false) subtitles(sc, t, st);
  if (plan.finish) bokeh(t, sc, st.bokeh || '#ffffff');
}
window.setup = async (cfg) => {
  plan = cfg; W = cfg.width; H = cfg.height; S = Math.min(W, H) / 1080; c.width = W; c.height = H; off.width = W; off.height = H; off2.width = W; off2.height = H; acc.width = W; acc.height = H; style = makeStyle(cfg.style, cfg.look); L = layout();
  scenes = cfg.scenes.map((s, i) => { const seed = hash(s.title + i); const pal = style.palettes[(seed + i) % style.palettes.length]; return {...s, seed, pal, artLayers: null}; });
  // A picture that cannot be decoded falls back to the style's own motif; it never stops the render.
  for (const scene of scenes) {
    if (scene.art) { try { scene.artLayers = await Promise.all((scene.layers?.length ? scene.layers : [scene.art]).map((svg) => rasterize(svg, L.art.side))); } catch (error) { scene.artLayers = null; } }
    prepareText(scene);
    scene.beats = planBeats(scene);
  }
  if (cfg.three !== false) await initThree(L.art.side, cfg);
  if (T3) scenes.forEach((scene, i) => {
    try {
      if (scene.artLayers) scene.three = buildPictureScene(scene, scene.artLayers, style.base === '3d' ? hexColor(style.bokeh || '#9bb8ff') : 0xffffff);
      else if (cfg.style === '3d') scene.three = buildMotifScene(scene, cfg.look && cfg.look.motif != null ? cfg.look.motif : (scenes[0].seed + i) % MOTIFS);
    } catch (error) { console.error('three scene failed', error && error.message); scene.three = null; }
  });
};
function sceneTo(ctx, i, t) { const keep = g; g = ctx; g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.clearRect(0, 0, W, H); drawScene(i, t); g = keep; }
const CROSSFADE = .4;
// Cuts between scenes: a whip (slide with blur), a zoom-through, a flash or a plain fade; noir
// keeps to fades and flashes.
const TRANSITIONS = {'2d': ['whip', 'zoom'], '3d': ['zoom', 'flash', 'whip'], cartoon: ['whip', 'zoom', 'flash'], noir: ['fade', 'flash']};
function blend(kind, dir, u, A, B) {
  const e = eio(u), bell = Math.sin(Math.PI * u);
  const put = (img, dx, scale, alpha, blur) => {
    g.save(); g.globalAlpha = alpha; if (plan.finish && blur > .5) g.filter = `blur(${blur.toFixed(1)}px)`;
    g.translate(W / 2 + dx, H / 2); g.scale(scale, scale); g.drawImage(img, -W / 2, -H / 2); g.restore();
  };
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  if (kind === 'whip') { put(A, -dir * e * W, 1, 1, 26 * S * bell); put(B, dir * (1 - e) * W, 1, 1, 26 * S * bell); }
  else if (kind === 'zoom') { put(B, 0, .86 + .14 * e, 1, 14 * S * bell); put(A, 0, 1 + .55 * e, 1 - e, 14 * S * bell); }
  else { put(A, 0, 1, 1, 0); put(B, 0, 1, e, 0); if (kind === 'flash') { g.globalAlpha = .6 * bell * bell; g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.globalAlpha = 1; } }
}
function compose(T) {
  let acc = 0;
  for (let i = 0; i < scenes.length; i++) {
    const d = scenes[i].dur;
    if (T < acc + d || i === scenes.length - 1) {
      const t = T - acc; g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1;
      if (i > 0 && t < CROSSFADE) {
        // The previous scene keeps moving underneath while the next one comes in.
        sceneTo(off2Ctx, i - 1, scenes[i - 1].dur + t); sceneTo(offCtx, i, t);
        const list = TRANSITIONS[plan.style];
        blend(list[(i - 1) % list.length], i % 2 ? 1 : -1, t / CROSSFADE, off2, off);
      } else sceneTo(mainCtx, i, t);
      const fadeIn = i === 0 ? clamp(t / .4) : 1, fadeOut = i === scenes.length - 1 ? clamp((d - t) / .6) : 1, f = Math.min(fadeIn, fadeOut);
      if (f < 1) { g.fillStyle = `rgba(0,0,0,${1 - f})`; g.fillRect(0, 0, W, H); }
      return;
    }
    acc += d;
  }
}
// With the film finish each frame averages three instants inside a half-frame shutter, so fast
// things (rain, confetti, entrances) blur along their motion instead of strobing.
const SUBFRAMES = 3, SHUTTER = .5 / 30;
// Blurring matters only while something moves fast (a cut between scenes or a camera punch);
// the rest of the time a single sample is identical and three times cheaper.
function moving(T) {
  let acc = 0;
  for (let i = 0; i < scenes.length; i++) {
    const d = scenes[i].dur;
    if (T < acc + d || i === scenes.length - 1) {
      const t = T - acc;
      return (i > 0 && t < CROSSFADE + .05) || scenes[i].beats.some((beat, k) => k > 0 && t >= beat.start && t < beat.start + .55);
    }
    acc += d;
  }
  return false;
}
window.frame = (T) => {
  if (!plan.finish || !moving(T)) { compose(T); return c.toDataURL('image/jpeg', .92); }
  accCtx.setTransform(1, 0, 0, 1, 0, 0);
  for (let k = 0; k < SUBFRAMES; k++) {
    compose(Math.max(0, T - SHUTTER * k / (SUBFRAMES - 1)));
    accCtx.globalAlpha = 1 / (k + 1); accCtx.drawImage(c, 0, 0);
  }
  accCtx.globalAlpha = 1; g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.drawImage(acc, 0, 0);
  return c.toDataURL('image/jpeg', .92);
};
window.ready = Promise.all([
  import('./text-layout.mjs'), document.fonts.load('700 40px Sans'), document.fonts.load('700 40px Serif'),
]).then(([layoutModule]) => { textLayout = layoutModule; });
