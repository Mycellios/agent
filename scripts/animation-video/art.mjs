// Scene illustrations written by the Mico as SVG. The picture is only ever shown as an image
// inside the stage canvas (an <img> never runs scripts or loads anything), but the markup is
// still checked against a small allowlist here, before any process starts: a fixed set of
// shape elements and presentation attributes, no text, styles, images, filters, links or
// entities, and references only to ids inside the same picture.
export const ART_LIMITS = {
  perScene: 12_000,
  total: 60_000,
  elements: 600,
  depth: 10,
  value: 6_000,
};
export const ART_VIEWBOX = '0 0 1000 1000';
const SVG_NS = 'http://www.w3.org/2000/svg';

const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const ELEMENTS = new Set(['g', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', ...SHAPES]);
const ATTRIBUTES = new Set([
  'id', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'opacity', 'fill-opacity', 'stroke-opacity', 'fill-rule', 'clip-rule', 'clip-path', 'transform',
  'd', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points',
  'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'fx', 'fy', 'spreadMethod',
]);
// Letters, digits and the punctuation of numbers, colours, transforms and url(#id): nothing that
// can open an entity, a path, a scheme or a second URL.
const SAFE_VALUE = /^[A-Za-z0-9 #.,()%+\-_]*$/;
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,40}$/;
const LOCAL_URL = /url\(([^)]*)\)/g;

function checkValue(name, value, issues, at) {
  if (value.length > ART_LIMITS.value) return issues.push(`${at} ${name} is too long.`);
  if (!SAFE_VALUE.test(value)) return issues.push(`${at} ${name} has characters that are not allowed.`);
  if (name === 'id' && !ID.test(value)) issues.push(`${at} id "${value}" is not a plain name.`);
  for (const match of value.matchAll(LOCAL_URL)) {
    if (!/^#[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(match[1].trim())) issues.push(`${at} ${name} may only point at an id in the same picture.`);
  }
  if (/url\s*\(/i.test(value.replace(LOCAL_URL, '')) || /javascript|data:|https?:|\/\//i.test(value)) issues.push(`${at} ${name} may not load anything.`);
}

/** Returns {ok:true, svg} with the root rebuilt to fixed size attributes, or {ok:false, issues}. */
export function validateArt(raw, at = 'art') {
  if (typeof raw !== 'string') return {ok: false, issues: [`${at} must be an SVG string.`]};
  const text = raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (text.length === 0 || text.length > ART_LIMITS.perScene) return {ok: false, issues: [`${at} must be 1-${ART_LIMITS.perScene} characters.`]};
  const issues = [];
  const stack = [];
  let rootSeen = false, closed = false, count = 0, inner = '', pos = 0;
  const tops = []; // the direct children of <svg>, as spans of `inner`
  let nestedDefs = false; // a gradient or clip path declared inside a shape group
  const tag = /<(\/?)([A-Za-z][A-Za-z0-9]*)((?:[ \t\r\n]+[A-Za-z][A-Za-z0-9:-]*[ \t\r\n]*=[ \t\r\n]*"[^"]*")*)[ \t\r\n]*(\/?)>/y;
  while (pos < text.length && issues.length < 6) {
    if (text[pos] !== '<') {
      // Only whitespace may sit between tags: no text nodes, so no <text> or stray markup.
      const next = text.indexOf('<', pos);
      const chunk = text.slice(pos, next === -1 ? text.length : next);
      if (/[^ \t\r\n]/.test(chunk)) { issues.push(`${at} has text outside tags.`); break; }
      pos += chunk.length;
      continue;
    }
    tag.lastIndex = pos;
    const match = tag.exec(text);
    if (!match) { issues.push(`${at} has markup that is not a plain tag near character ${pos}.`); break; }
    const [whole, slash, name, attrText, selfClose] = match;
    pos += whole.length;
    const attrs = [...attrText.matchAll(/([A-Za-z][A-Za-z0-9:-]*)[ \t\r\n]*=[ \t\r\n]*"([^"]*)"/g)].map((m) => [m[1], m[2]]);
    if (name === 'svg' && !rootSeen && !slash) {
      rootSeen = true;
      const seen = Object.fromEntries(attrs);
      if (seen.xmlns !== SVG_NS) issues.push(`${at} root must declare xmlns="${SVG_NS}".`);
      if (seen.viewBox !== ART_VIEWBOX) issues.push(`${at} root viewBox must be "${ART_VIEWBOX}".`);
      if (attrs.length !== 2 || attrs.some(([key]) => key !== 'xmlns' && key !== 'viewBox')) issues.push(`${at} root may only hold xmlns and viewBox, once each.`);
      if (selfClose) { closed = true; }
      else stack.push('svg');
      continue;
    }
    if (!rootSeen) { issues.push(`${at} must start with <svg>.`); break; }
    if (closed) { issues.push(`${at} has content after </svg>.`); break; }
    if (slash) {
      if (attrs.length || stack.pop() !== name) { issues.push(`${at} has a closing tag that does not match.`); break; }
      if (name === 'svg') closed = true; else {
        inner += whole;
        if (stack.length === 1) tops[tops.length - 1].end = inner.length;
      }
      continue;
    }
    if (!ELEMENTS.has(name)) { issues.push(`${at} element <${name}> is not allowed.`); break; }
    if (++count > ART_LIMITS.elements) { issues.push(`${at} has more than ${ART_LIMITS.elements} elements.`); break; }
    if (stack.length > ART_LIMITS.depth) { issues.push(`${at} nests deeper than ${ART_LIMITS.depth}.`); break; }
    const names = new Set();
    for (const [key, value] of attrs) {
      if (!ATTRIBUTES.has(key) || names.has(key)) issues.push(`${at} <${name}> attribute "${key}" is not allowed.`);
      names.add(key);
      checkValue(key, value, issues, `${at} <${name}>`);
    }
    if (stack.length === 1) tops.push({name, start: inner.length, end: -1});
    else if (NON_VISUAL.has(name) && stack[1] !== 'defs') nestedDefs = true;
    inner += whole;
    if (stack.length === 1 && selfClose) tops[tops.length - 1].end = inner.length;
    if (!selfClose) stack.push(name);
  }
  if (!issues.length && (!rootSeen || !closed || stack.length)) issues.push(`${at} is not a complete <svg>…</svg> picture.`);
  if (issues.length) return {ok: false, issues};
  const wrap = (body) => `<svg xmlns="${SVG_NS}" viewBox="${ART_VIEWBOX}" width="1000" height="1000">${body}</svg>`;
  return {ok: true, svg: wrap(inner), layers: nestedDefs ? [wrap(inner)] : depthLayers(inner, tops, wrap)};
}

const NON_VISUAL = new Set(['defs', 'linearGradient', 'radialGradient', 'clipPath']);
export const MAX_LAYERS = 4;
/**
 * Splits a picture into depth layers, back to front, for parallax: each visible top-level shape or
 * group is a layer (a Mico that draws layered `<g>`s controls them); more than MAX_LAYERS are
 * grouped into three bands in paint order. Every layer keeps all shared definitions, so gradients
 * still resolve. A picture with a single visible child, or with definitions nested inside a group
 * (another layer might reference them), stays one layer.
 */
function depthLayers(inner, tops, wrap) {
  const shared = tops.filter((top) => NON_VISUAL.has(top.name)).map((top) => inner.slice(top.start, top.end)).join('');
  const visible = tops.filter((top) => !NON_VISUAL.has(top.name)).map((top) => inner.slice(top.start, top.end));
  if (visible.length < 2) return [wrap(inner)];
  const groups = visible.length <= MAX_LAYERS
    ? visible.map((piece) => [piece])
    : [0, 1, 2].map((band) => visible.slice(Math.floor(visible.length * band / 3), Math.floor(visible.length * (band + 1) / 3)));
  return groups.map((pieces) => wrap(shared + pieces.join('')));
}
