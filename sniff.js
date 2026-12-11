/**
 * Определение реального формата файла по содержимому.
 *
 * Расширение .doc часто бывает «обманкой»: под ним встречаются DOCX, RTF,
 * HTML, MHTML и Word 2003 XML. Здесь формат определяется по сигнатуре,
 * а расширение используется только как запасной вариант.
 */

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function extensionOf(name) {
  const match = /\.([a-z0-9]+)$/i.exec(name || '');
  return match ? match[1].toLowerCase() : '';
}

function startsWithBytes(bytes, pattern, offset = 0) {
  if (bytes.length < offset + pattern.length) return false;
  for (let i = 0; i < pattern.length; i += 1) {
    if (bytes[offset + i] !== pattern[i]) return false;
  }
  return true;
}

function ascii(bytes) {
  let out = '';
  const limit = Math.min(bytes.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function hasPdfHeader(bytes) {
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i + 4 < limit; i += 1) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46
    ) {
      return true;
    }
  }
  return false;
}

export function looksLikeText(bytes) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  if (!sample.length) return false;

  let printable = 0;
  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte !== 127)) {
      printable += 1;
    }
  }

  return printable / sample.length > 0.92;
}

export function sniffFormat(file, head) {
  const bytes = head instanceof Uint8Array ? head : new Uint8Array(head || []);
  const ext = extensionOf(file && file.name);

  if (hasPdfHeader(bytes)) return 'pdf';

  // ZIP: DOCX и другие Open XML пакеты
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06])) {
    return 'docx';
  }

  // OLE-контейнер: Word 97–2003, Word 6/95
  if (startsWithBytes(bytes, CFB_MAGIC)) return 'doc';

  const text = ascii(bytes).trimStart();
  const lower = text.toLowerCase();

  if (/^\{\\rtf/.test(text)) return 'rtf';

  // MHTML (Word «веб-страница одним файлом»)
  if (lower.includes('mime-version') && /multipart\/(related|mixed)|content-location:/.test(lower)) {
    return 'mhtml';
  }

  // Для явного .txt не пытаемся угадывать HTML/XML по словам в тексте
  if (ext === 'txt' || ext === 'text') return 'txt';

  // FB2 (FictionBook)
  if (/<(?:\w+:)?FictionBook[\s>]/i.test(text)) return 'fb2';

  // Word 2003 XML
  if (
    /worddocument|wordprocessingml|schemas\.microsoft\.com\/office\/word/i.test(text)
  ) {
    return 'wordxml';
  }

  // HTML, сохранённый под именем .doc
  if (/<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<meta[\s>]/i.test(text)) {
    return 'html';
  }

  // BOM-текст
  if (startsWithBytes(bytes, [0xef, 0xbb, 0xbf]) || startsWithBytes(bytes, [0xff, 0xfe]) || startsWithBytes(bytes, [0xfe, 0xff])) {
    return 'txt';
  }

  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (ext === 'rtf') return 'rtf';
  if (ext === 'fb2') return 'fb2';

  // Файл с расширением .doc, внутри которого обычный текст
  if (ext === 'doc') return looksLikeText(bytes) ? 'txt' : 'doc';

  if (looksLikeText(bytes)) return 'txt';
  return null;
}
