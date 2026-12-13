// Work out line breaks once per scene using the stage's loaded font metrics. Keep long
// unbroken strings inside the safe area without clipping or splitting emoji and accents.
function splitWide(word, width, measure) {
  if (measure(word) <= width) return [word];
  const parts = [];
  let line = '';
  for (const {segment} of new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(word)) {
    if (line && measure(line + segment) > width) {
      parts.push(line);
      line = '';
    }
    line += segment;
  }
  if (line) parts.push(line);
  return parts;
}

// Start with the fewest lines, then bring the lengths of adjacent lines closer together.
// Keep words with their measured widths and timestamps when changing a line break.
function rowsOf(words, width, space) {
  const rows = [];
  for (const word of words) {
    const row = rows.at(-1);
    if (!row || row.width + space + word.size > width) rows.push({words: [word], width: word.size});
    else {
      row.words.push(word);
      row.width += space + word.size;
    }
  }
  for (let i = rows.length - 1; i > 0; i--) {
    const prev = rows[i - 1], row = rows[i];
    while (prev.words.length > 1) {
      const extra = prev.words.at(-1).size + space;
      if (row.width + extra >= prev.width) break;
      row.words.unshift(prev.words.pop());
      row.width += extra;
      prev.width -= extra;
    }
  }
  return rows;
}

export function fitTitle(text, {width, height, size}, measureAt) {
  const words = text.trim().split(/\s+/);
  for (let px = Math.round(size); px >= 1; px--) {
    const measure = measureAt(px);
    // Prefer intact words. Long tokens can break at graphemes at smaller sizes.
    if (px > size * .52 && words.some((word) => measure(word) > width)) continue;
    const parts = words.flatMap((word) => splitWide(word, width, measure)).map((word) => ({word, size: measure(word)}));
    const rows = rowsOf(parts, width, measure(' '));
    const lineHeight = px * 1.12;
    if (rows.length * lineHeight <= height) {
      return {lines: rows.map((row) => row.words.map((item) => item.word).join(' ')), px, lineHeight};
    }
  }
  throw new Error('No room for the title');
}

// A caption contains at most two lines. Times are apportioned by length and punctuation
// because the local voice times whole scenes.
export function planCaptions(scene, width, measure, space) {
  const words = scene.narration.trim().split(/\s+/).flatMap((word) => splitWide(word, width, measure));
  const weight = (word) => word.length + 1 + (/[,;:]$/.test(word) ? 3 : /[.!?…]$/.test(word) ? 5 : 0);
  const total = words.reduce((sum, word) => sum + weight(word), 0);
  let elapsed = 0;
  const timed = words.map((word) => {
    const start = scene.lead + scene.speech * elapsed / total;
    elapsed += weight(word);
    return {word, size: measure(word), start, end: scene.lead + scene.speech * elapsed / total};
  });
  const chunks = [];
  for (let start = 0; start < timed.length;) {
    let end = start + 1;
    // Hold a short phrase together. Prefer a pause and avoid an isolated final word.
    while (end < timed.length && end - start < 7) {
      if (end - start >= 2 && /[,;:.!?…]$/.test(timed[end - 1].word)) break;
      if (rowsOf(timed.slice(start, end + 1), width, space).length > 2) break;
      end++;
    }
    if (end === timed.length - 1 && end - start > 2 && !/[,;:.!?…]$/.test(timed[end - 1].word)) end--;
    chunks.push({rows: rowsOf(timed.slice(start, end), width, space), start: timed[start].start, end: timed[end - 1].end});
    start = end;
  }
  if (chunks.length) chunks.at(-1).end += .4;
  return chunks;
}
