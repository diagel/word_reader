/**
 * Извлечение текста из RTF.
 *
 * Некоторые файлы с расширением .doc на самом деле являются RTF.
 * Парсер намеренно простой: ему нужен только читаемый текст, а не
 * полное воспроизведение форматирования.
 */

const SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'objdata',
  'header',
  'headerl',
  'headerr',
  'headerf',
  'footer',
  'footerl',
  'footerr',
  'footerf',
  'footnote',
  'annotation',
  'atnid',
  'atnauthor',
  'atndate',
  'atnref',
  'atntime',
  'fldinst',
  'listtable',
  'listoverridetable',
  'rsidtbl',
  'generator',
  'themedata',
  'datastore',
  'latentstyles',
  'xmlnstbl',
  'pgdsctbl',
  'mmathPr',
  'filetbl',
  'revtbl',
  'blipuid',
  'shppict',
  'nonshppict',
]);

const SIMPLE_SYMBOLS = {
  par: '\n',
  line: '\n',
  sect: '\n',
  page: '\n',
  row: '\n',
  tab: '\t',
  cell: '\t',
  emdash: '\u2014',
  endash: '\u2013',
  lquote: '\u2018',
  rquote: '\u2019',
  ldblquote: '\u201c',
  rdblquote: '\u201d',
  bullet: '\u2022',
  emspace: ' ',
  enspace: ' ',
  qmspace: ' ',
};

const codepageDecoders = new Map();

function decoderForCodepage(codepage) {
  let label;
  if (codepage >= 1250 && codepage <= 1258) label = `windows-${codepage}`;
  else if (codepage === 65001) label = 'utf-8';
  else if (codepage === 10000) label = 'macintosh';
  else label = 'windows-1252';

  let decoder = codepageDecoders.get(label);
  if (!decoder) {
    try {
      decoder = new TextDecoder(label);
    } catch {
      decoder = new TextDecoder('windows-1252');
    }
    codepageDecoders.set(label, decoder);
  }
  return decoder;
}

export function extractRtfText(source) {
  if (typeof source !== 'string') return '';

  let out = '';
  let i = 0;
  let skip = false;
  let uc = 1;
  let fallback = 0;
  let codepage = 1252;

  const stack = [];
  const decoder = () => decoderForCodepage(codepage);

  // Байты \'hh копим, чтобы многобайтовые кодировки (UTF-8) собирались целиком.
  const pending = [];
  const flushBytes = () => {
    if (!pending.length) return;
    out += decoder().decode(Uint8Array.from(pending));
    pending.length = 0;
  };

  while (i < source.length) {
    const ch = source[i];

    if (!(ch === '\\' && source[i + 1] === "'")) flushBytes();

    if (ch === '{') {
      stack.push({ skip, uc, fallback, codepage });
      // Пропуск наследуется: вложенные группы внутри пропускаемого
      // назначения (например, \fonttbl) тоже не должны давать текст.
      fallback = 0;
      i += 1;

      if (source.startsWith('\\*', i)) {
        skip = true;
        i += 2;
      }
      continue;
    }

    if (ch === '}') {
      const previous = stack.pop();
      if (previous) {
        skip = previous.skip;
        uc = previous.uc;
        fallback = previous.fallback;
        codepage = previous.codepage;
      }
      i += 1;
      continue;
    }

    if (ch === '\\') {
      const next = source[i + 1];

      if (next === undefined) {
        i += 1;
        continue;
      }

      // \'hh — байт в кодировке документа
      if (next === "'") {
        const hex = source.slice(i + 2, i + 4);
        i += 4;
        if (fallback > 0) {
          fallback -= 1;
        } else if (!skip && /^[0-9a-f]{2}$/i.test(hex)) {
          pending.push(parseInt(hex, 16));
        }
        continue;
      }

      if (next === '\\' || next === '{' || next === '}') {
        if (!skip) out += next;
        i += 2;
        continue;
      }

      if (next === '*') {
        skip = true;
        i += 2;
        continue;
      }

      if (next === '~') {
        if (!skip) out += '\u00a0';
        i += 2;
        continue;
      }

      if (next === '_') {
        if (!skip) out += '-';
        i += 2;
        continue;
      }

      if (next === '-') {
        i += 2;
        continue;
      }

      if (next === '\r' || next === '\n') {
        if (!skip) out += '\n';
        i += 2;
        if (source[i] === '\n') i += 1;
        continue;
      }

      if (!/[a-zA-Z]/.test(next)) {
        i += 2;
        continue;
      }

      // управляющее слово
      let end = i + 1;
      while (end < source.length && /[a-zA-Z]/.test(source[end])) end += 1;
      const word = source.slice(i + 1, end);

      let paramStart = end;
      let paramEnd = end;
      if (source[paramEnd] === '-') paramEnd += 1;
      while (paramEnd < source.length && /[0-9]/.test(source[paramEnd])) paramEnd += 1;
      const hasParam = paramEnd > end;
      const param = hasParam ? Number(source.slice(paramStart, paramEnd)) : null;

      if (source[paramEnd] === ' ') paramEnd += 1;
      i = paramEnd;

      if (word === 'bin') {
        i += Math.max(0, param || 0);
        continue;
      }

      if (SKIP_DESTINATIONS.has(word)) {
        skip = true;
        continue;
      }

      if (word === 'fldrslt') {
        skip = false;
        continue;
      }

      if (word === 'uc') {
        uc = Number.isFinite(param) && param >= 0 ? param : 1;
        continue;
      }

      if (word === 'ansicpg') {
        if (Number.isFinite(param)) codepage = param;
        continue;
      }

      if (word === 'u') {
        let code = Number.isFinite(param) ? param : 0;
        if (code < 0) code += 65536;
        if (!skip) out += String.fromCharCode(code);
        fallback = uc;
        continue;
      }

      if (!skip) {
        if (Object.prototype.hasOwnProperty.call(SIMPLE_SYMBOLS, word)) {
          out += SIMPLE_SYMBOLS[word];
        } else if (word === 'chpgn' || word === 'chftn') {
          // номера страниц и сносок не нужны
        }
      }
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (fallback > 0) {
      fallback -= 1;
      i += 1;
      continue;
    }

    if (!skip) out += ch;
    i += 1;
  }

  flushBytes();
  return out;
}
