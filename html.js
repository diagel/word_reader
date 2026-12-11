/**
 * Извлечение текста из документов, которые на самом деле являются
 * веб-форматами: HTML, MHTML (веб-страница Word одним файлом) и
 * Word 2003 XML. Такие файлы часто встречаются с расширением .doc.
 */

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'template',
  'head',
  'title',
  'meta',
  'link',
  'object',
  'iframe',
  'svg',
]);

const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'center',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

function walkHtml(node, out) {
  if (node.nodeType === 3) {
    out.push(node.nodeValue || '');
    return;
  }
  if (node.nodeType !== 1) return;

  const tag = (node.localName || node.tagName || '').toLowerCase();
  if (SKIP_TAGS.has(tag)) return;

  if (tag === 'br') {
    out.push('\n');
    return;
  }

  const block = BLOCK_TAGS.has(tag);
  if (block) out.push('\n');

  for (const child of node.childNodes) walkHtml(child, out);

  if (block) out.push('\n');
}

export function extractHtmlText(html) {
  if (typeof html !== 'string' || !html.trim()) return '';

  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (!doc || !doc.body) return '';

  const out = [];
  walkHtml(doc.body, out);
  return out.join('');
}

export function extractWordXmlText(xml) {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (!doc || doc.getElementsByTagName('parsererror').length) {
    throw new Error('WORD_XML_PARSE');
  }

  const body = doc.getElementsByTagNameNS('*', 'body')[0] || doc.documentElement;
  if (!body) return '';

  const out = [];

  const visit = (node) => {
    if (node.nodeType === 1) {
      const name = (node.localName || node.tagName || '').toLowerCase();

      if (name === 't') {
        out.push(node.textContent || '');
        return;
      }
      if (name === 'tab') {
        out.push('\t');
        return;
      }
      if (name === 'br' || name === 'cr') {
        out.push('\n');
        return;
      }

      const block = name === 'p' || name === 'tr';
      if (block) out.push('\n');

      for (const child of node.childNodes) visit(child);

      if (block) out.push('\n');
      return;
    }

    if (node.nodeType === 9 || node.nodeType === 11) {
      for (const child of node.childNodes) visit(child);
    }
  };

  visit(body);
  return out.join('');
}

/* ------------------------------------------------------------------ */
/* MHTML                                                               */
/* ------------------------------------------------------------------ */

function latin1(bytes) {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return out;
}

function parseHeaders(text) {
  const headers = new Map();
  let current = null;

  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine) continue;
    if ((rawLine.startsWith(' ') || rawLine.startsWith('\t')) && current) {
      headers.set(current, `${headers.get(current)} ${rawLine.trim()}`);
      continue;
    }
    const colon = rawLine.indexOf(':');
    if (colon < 0) continue;
    current = rawLine.slice(0, colon).trim().toLowerCase();
    headers.set(current, rawLine.slice(colon + 1).trim());
  }

  return headers;
}

function charsetOf(contentType) {
  const match = /charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
  return match ? (match[1] || match[2]) : '';
}

function decodeBytes(bytes, charset) {
  if (charset) {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      // неизвестная кодировка — пробуем ниже
    }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

function decodeQuotedPrintable(text) {
  const clean = text.replace(/=\r?\n/g, '');
  const bytes = [];

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '=' && /^[0-9a-f]{2}$/i.test(clean.slice(i + 1, i + 3))) {
      bytes.push(parseInt(clean.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(clean.charCodeAt(i) & 0xff);
    }
  }

  return Uint8Array.from(bytes);
}

function decodeBase64(text) {
  const clean = text.replace(/[^A-Za-z0-9+/=]/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodePart(headers, body) {
  const contentType = headers.get('content-type') || 'text/plain';
  const encoding = (headers.get('content-transfer-encoding') || '').toLowerCase();

  let bytes;
  if (encoding.includes('base64')) {
    bytes = decodeBase64(body);
  } else if (encoding.includes('quoted-printable')) {
    bytes = decodeQuotedPrintable(body);
  } else {
    bytes = Uint8Array.from(body, (ch) => ch.charCodeAt(0) & 0xff);
  }

  return decodeBytes(bytes, charsetOf(contentType));
}

function splitPart(segment) {
  const trimmed = segment.replace(/^\r?\n/, '');
  if (!trimmed || trimmed.startsWith('--')) return null;

  const match = /\r?\n\r?\n/.exec(trimmed);
  if (!match) return null;

  const headers = parseHeaders(trimmed.slice(0, match.index));
  const body = trimmed.slice(match.index + match[0].length);
  return { headers, body };
}

export function extractMhtmlText(bytes) {
  const raw = latin1(bytes);
  const firstBreak = /\r?\n\r?\n/.exec(raw);
  if (!firstBreak) throw new Error('MHTML_NO_HEADERS');

  const rootHeaders = parseHeaders(raw.slice(0, firstBreak.index));
  const boundaryMatch = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(
    rootHeaders.get('content-type') || '',
  );
  if (!boundaryMatch) throw new Error('MHTML_NO_BOUNDARY');

  const boundary = boundaryMatch[1] || boundaryMatch[2];
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const segments = raw.split(new RegExp(`--${escaped}`));

  let fallback = '';

  for (const segment of segments) {
    const part = splitPart(segment);
    if (!part) continue;

    const type = part.headers.get('content-type') || 'text/plain';
    if (/text\/html/i.test(type)) return decodePart(part.headers, part.body);
    if (/text\/plain/i.test(type) && !fallback) {
      fallback = decodePart(part.headers, part.body);
    }
  }

  if (fallback) return fallback;
  throw new Error('MHTML_NO_TEXT');
}
