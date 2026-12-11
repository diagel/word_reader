/**
 * Извлечение текста из FB2 (FictionBook).
 *
 * FB2 — это XML: основной текст лежит в элементах <body>, а картинки —
 * в <binary>. Картинки, описание книги и стили пропускаем.
 */

const SKIP_TAGS = new Set([
  'binary',
  'description',
  'stylesheet',
  'script',
  'image',
  'coverpage',
]);

const BLOCK_TAGS = new Set([
  'body',
  'section',
  'title',
  'subtitle',
  'p',
  'v',
  'stanza',
  'epigraph',
  'cite',
  'poem',
  'annotation',
  'text-author',
  'date',
  'table',
  'tr',
  'td',
  'th',
]);

function walkFb2(node, out) {
  if (node.nodeType === 3) {
    out.push(node.nodeValue || '');
    return;
  }
  if (node.nodeType !== 1) return;

  const tag = (node.localName || node.tagName || '').toLowerCase();
  if (SKIP_TAGS.has(tag)) return;

  if (tag === 'empty-line') {
    out.push('\n');
    return;
  }

  if (tag === 'br') {
    out.push('\n');
    return;
  }

  const block = BLOCK_TAGS.has(tag);
  if (block) out.push('\n');

  for (const child of node.childNodes) walkFb2(child, out);

  if (block) out.push('\n');
}

function fb2Error(code) {
  const error = new Error(code);
  error.name = 'Fb2FormatError';
  error.code = code;
  return error;
}

export function extractFb2Text(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (!doc || doc.getElementsByTagName('parsererror').length) {
    throw fb2Error('FB2_PARSE');
  }

  const root = doc.documentElement;
  if (!root) return '';

  const rootName = (root.localName || root.tagName || '').toLowerCase();
  const bodies = Array.from(doc.getElementsByTagNameNS('*', 'body'));

  if (!bodies.length && rootName !== 'fictionbook') {
    throw fb2Error('FB2_NOT_FICTIONBOOK');
  }

  const out = [];
  for (const body of bodies.length ? bodies : [root]) walkFb2(body, out);

  return out.join('');
}
