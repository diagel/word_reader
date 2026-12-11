/**
 * Извлечение текста из «классического» Word 97–2003 (.doc).
 *
 * Файл .doc — это OLE-контейнер (CFB). Текст хранится в потоке WordDocument,
 * а таблица фрагментов (piece table) — в потоке 0Table/1Table. Здесь читается
 * именно она, поэтому текст извлекается без конвертеров и внешних сервисов.
 *
 * data   — ArrayBuffer или Uint8Array с содержимым .doc
 * CFB    — объект библиотеки cfb (глобальный CFB на странице)
 */

const FIB_MAGIC_97 = 0xa5ec;
const FIB_MAGIC_6 = 0xa5dc; // Word 6.0 / 95
const FIB_ENCRYPTED = 0x0100;
const FIB_WHICH_TABLE = 0x0200;
const PIECE_COMPRESSED = 0x40000000;
const PIECE_FC_MASK = 0x3fffffff;

const CYRILLIC_LIDS = new Set([
  0x0402, // болгарский
  0x0419, // русский
  0x0422, // украинский
  0x0423, // белорусский
  0x042f, // македонский
  0x0c1a, // сербский (кириллица)
  0x1c1a,
  0x281a,
]);

const CENTRAL_EUROPE_LIDS = new Set([
  0x0405, // чешский
  0x040e, // венгерский
  0x0415, // польский
  0x0418, // румынский
  0x041a, // хорватский
  0x041b, // словацкий
  0x0424, // словенский
]);

export class DocFormatError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'DocFormatError';
    this.code = code;
  }
}

function toBytes(value) {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (typeof value === 'string') {
    const bytes = new Uint8Array(value.length);
    for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
    return bytes;
  }
  return null;
}

function u16(bytes, offset) {
  if (offset < 0 || offset + 2 > bytes.length) return 0;
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset) {
  if (offset < 0 || offset + 4 > bytes.length) return 0;
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function findStream(container, name) {
  const wanted = name.toLowerCase();
  const entries = container && container.FileIndex ? container.FileIndex : [];
  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string') continue;
    if (entry.name.toLowerCase() !== wanted) continue;
    const content = toBytes(entry.content);
    if (content && content.length) return content;
  }
  return null;
}

function decodeUtf16le(bytes) {
  return new TextDecoder('utf-16le').decode(bytes);
}

function codepageForLid(lid) {
  if (CYRILLIC_LIDS.has(lid)) return 'windows-1251';
  if (CENTRAL_EUROPE_LIDS.has(lid)) return 'windows-1250';
  if (lid === 0x0425 || lid === 0x0426 || lid === 0x0427) return 'windows-1257'; // Балтия
  if ((lid & 0x03ff) === 0x1f) return 'windows-1254'; // турецкий
  return 'windows-1252';
}

const decoders = new Map();

function decodeSingleByte(bytes, encoding) {
  let decoder = decoders.get(encoding);
  if (!decoder) {
    decoder = new TextDecoder(encoding);
    decoders.set(encoding, decoder);
  }
  return decoder.decode(bytes);
}

function looksLikeUtf16(bytes) {
  if (bytes.length < 4) return false;
  const pairs = Math.floor(bytes.length / 2);
  let zeros = 0;
  let sample = 0;
  for (let i = 0; i < pairs && sample < 2000; i += 1) {
    if (bytes[i * 2 + 1] === 0 && bytes[i * 2] !== 0) zeros += 1;
    sample += 1;
  }
  return sample > 0 && zeros / sample > 0.3;
}

function cleanWordText(text) {
  let out = text;

  // Служебные поля: между \x13 (начало) и \x14 (разделитель) идёт код поля.
  for (let i = 0; i < 3; i += 1) {
    out = out.replace(/\x13[^\x13\x14\x15]*\x14/g, '');
  }

  return out
    .replace(/[\x13\x14\x15]/g, '')
    .replace(/\x07/g, '\n') // конец ячейки / строки таблицы
    .replace(/\r/g, '\n')
    .replace(/[\x0b\x0c]/g, '\n')
    .replace(/\x1e/g, '-')
    .replace(/\x1f/g, '')
    .replace(/\u00ad/g, '')
    .replace(/[\x00-\x08\x0e-\x1f]/g, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

function fallbackPlainText(doc, lid, ccpText) {
  const fcMin = u32(doc, 0x18);
  const fcMac = u32(doc, 0x1c);
  if (fcMac <= fcMin || fcMin >= doc.length) {
    throw new DocFormatError('DOC_NO_TEXT', 'В файле .doc не найден текст');
  }
  const end = Math.min(fcMac, doc.length);
  const raw = doc.subarray(fcMin, end);

  if (looksLikeUtf16(raw)) {
    const limit = ccpText > 0 ? ccpText * 2 : raw.length;
    return cleanWordText(decodeUtf16le(raw.subarray(0, Math.min(limit, raw.length))));
  }

  const limit = ccpText > 0 && ccpText < raw.length ? ccpText : raw.length;
  return cleanWordText(decodeSingleByte(raw.subarray(0, limit), codepageForLid(lid)));
}

function readPieceTable(table, fcClx, lcbClx) {
  if (!table || !lcbClx || fcClx + lcbClx > table.length) return null;

  let pos = fcClx;
  const end = fcClx + lcbClx;

  while (pos < end) {
    const clxt = table[pos];

    if (clxt === 0x01) {
      if (pos + 3 > end) break;
      const cb = u16(table, pos + 1);
      pos += 3 + cb;
      continue;
    }

    if (clxt === 0x02) {
      if (pos + 5 > end) break;
      const lcb = u32(table, pos + 1);
      const start = pos + 5;
      if (lcb >= 4 && start + lcb <= table.length) {
        return { start, length: lcb };
      }
      break;
    }

    break;
  }

  return null;
}

function extractFromPieces(doc, table, pieces, lid, ccpText) {
  const count = Math.floor((pieces.length - 4) / 12);
  if (count <= 0) return null;

  const cpsStart = pieces.start;
  const pcdStart = cpsStart + (count + 1) * 4;
  const encoding = codepageForLid(lid);
  let text = '';

  for (let i = 0; i < count; i += 1) {
    const cpStart = u32(table, cpsStart + i * 4);
    const cpEnd = u32(table, cpsStart + (i + 1) * 4);
    if (cpEnd <= cpStart) continue;
    if (ccpText > 0 && cpStart >= ccpText) break;

    const clippedCpEnd = ccpText > 0 ? Math.min(cpEnd, ccpText) : cpEnd;
    const charCount = clippedCpEnd - cpStart;
    if (charCount <= 0) continue;

    const fcRaw = u32(table, pcdStart + i * 8 + 2);
    const compressed = (fcRaw & PIECE_COMPRESSED) !== 0;
    const fc = fcRaw & PIECE_FC_MASK;

    if (compressed) {
      const offset = Math.floor(fc / 2);
      if (offset >= doc.length) continue;
      const raw = doc.subarray(offset, Math.min(offset + charCount, doc.length));
      text += decodeSingleByte(raw, encoding);
    } else {
      const offset = fc;
      if (offset >= doc.length) continue;
      const raw = doc.subarray(offset, Math.min(offset + charCount * 2, doc.length));
      text += decodeUtf16le(raw);
    }
  }

  return text;
}

export function extractLegacyDocText(data, CFB) {
  if (!CFB || typeof CFB.read !== 'function') {
    throw new DocFormatError('CFB_UNAVAILABLE', 'Не загружен модуль чтения OLE-файлов');
  }

  const bytes = toBytes(data);
  if (!bytes || bytes.length < 32) {
    throw new DocFormatError('DOC_TOO_SMALL', 'Файл .doc слишком мал или повреждён');
  }

  let container;
  try {
    container = CFB.read(bytes, { type: 'array' });
  } catch (error) {
    throw new DocFormatError('DOC_BAD_CONTAINER', 'Не удалось прочитать контейнер .doc');
  }

  const doc = findStream(container, 'WordDocument');
  if (!doc || doc.length < 0x20) {
    throw new DocFormatError('DOC_NO_WORD_STREAM', 'Это не файл Word или он повреждён');
  }

  const magic = u16(doc, 0);
  if (magic !== FIB_MAGIC_97 && magic !== FIB_MAGIC_6) {
    throw new DocFormatError('DOC_BAD_FIB', 'Некорректная структура файла .doc');
  }

  const lid = u16(doc, 0x06);
  const flags = u16(doc, 0x0a);

  if (flags & FIB_ENCRYPTED) {
    throw new DocFormatError('DOC_ENCRYPTED', 'Файл .doc защищён паролем');
  }

  // Word 6.0/95: текст лежит непрерывно между fcMin и fcMac,
  // таблицы фрагментов (CLX) в этих версиях ещё нет.
  if (magic === FIB_MAGIC_6) {
    return fallbackPlainText(doc, lid, 0);
  }

  // адреса структур FIB
  let pos = 0x20;
  const csw = u16(doc, pos);
  pos += 2 + csw * 2;

  const cslw = u16(doc, pos);
  pos += 2;
  const rglwStart = pos;
  pos += cslw * 4;

  const cbRgFcLcb = u16(doc, pos);
  pos += 2;
  const rgFcLcbStart = pos;

  const ccpText = cslw > 3 ? u32(doc, rglwStart + 3 * 4) : 0;

  // fcClx/lcbClx — 34-я пара в rgFcLcb97 (индекс 33)
  const clxPair = rgFcLcbStart + 33 * 8;
  const hasClxPair = cbRgFcLcb > 33 && clxPair + 8 <= doc.length;

  let tableName = flags & FIB_WHICH_TABLE ? '1Table' : '0Table';
  let table = findStream(container, tableName);
  if (!table) {
    tableName = tableName === '1Table' ? '0Table' : '1Table';
    table = findStream(container, tableName);
  }

  if (hasClxPair) {
    const fcClx = u32(doc, clxPair);
    const lcbClx = u32(doc, clxPair + 4);
    const pieces = readPieceTable(table, fcClx, lcbClx);
    if (pieces) {
      const text = extractFromPieces(doc, table, pieces, lid, ccpText);
      if (text && text.trim()) return cleanWordText(text);
    }
  }

  throw new DocFormatError('DOC_NO_TEXT', 'В файле .doc не найден текст');
}
