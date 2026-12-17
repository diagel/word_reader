import * as pdfjsLib from './vendor/pdf.min.mjs';
import { extractLegacyDocText } from './doc.js';
import { extractRtfText } from './rtf.js';
import { extractHtmlText, extractMhtmlText, extractWordXmlText } from './html.js';
import { extractFb2Text } from './fb2.js';
import { sniffFormat } from './sniff.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

const STANDARD_FONTS_URL = new URL('./vendor/standard_fonts/', import.meta.url).href;
const CMAPS_URL = new URL('./vendor/cmaps/', import.meta.url).href;

const $ = (selector) => document.querySelector(selector);

const els = {
  fileInput: $('#fileInput'),
  stage: $('#stage'),
  dropzone: $('#dropzone'),
  dropzoneError: $('#dropzoneError'),
  reader: $('#reader'),
  word: $('#word'),
  readerHint: $('#readerHint'),
  loading: $('#loading'),
  loadingText: $('#loadingText'),
  loadingBar: $('#loadingBar'),
  docInfo: $('#docInfo'),
  playBtn: $('#playBtn'),
  restartBtn: $('#restartBtn'),
  focusBtn: $('#focusBtn'),
  focusExit: $('#focusExit'),
  progress: $('#progress'),
  counter: $('#counter'),
  speedLabel: $('#speedLabel'),
  sidebar: $('#sidebar'),
  sidebarToggle: $('#sidebarToggle'),
  sidebarClose: $('#sidebarClose'),
  fontFamily: $('#fontFamily'),
  fontSizeRange: $('#fontSizeRange'),
  fontSizeValue: $('#fontSizeValue'),
  color: $('#color'),
  colorValue: $('#colorValue'),
  background: $('#background'),
  backgroundValue: $('#backgroundValue'),
  speedRange: $('#speedRange'),
  speedValue: $('#speedValue'),
  speedHint: $('#speedHint'),
  keepScreenOn: $('#keepScreenOn'),
  displayModeBtn: $('#displayModeBtn'),
  displayModeHint: $('#displayModeHint'),
  wordStack: $('#wordStack'),
  addBookmark: $('#addBookmark'),
  bookmarks: $('#bookmarks'),
  bookmarksEmpty: $('#bookmarksEmpty'),
  toast: $('#toast'),
};

const SETTINGS_KEY = 'rsvp-reader.settings.v1';
const BOOKMARKS_PREFIX = 'rsvp-reader.bookmarks.v1:';

const DEFAULT_SETTINGS = {
  fontFamily: "Georgia, 'Times New Roman', serif",
  fontSize: 64,
  color: '#f2f1ea',
  background: '#0c0e12',
  speed: 4,
  keepScreenOn: true,
  // 'fit' — слово подгоняется под ширину экрана (короткие крупнее)
  // 'stack' — фиксированный размер, поток слов снизу вверх, центральное яркое
  displayMode: 'fit',
};

const DISPLAY_MODES = ['fit', 'stack'];
const STACK_RADIUS = 3; // сколько соседних слов показывать с каждой стороны

const state = {
  words: [],
  index: 0,
  playing: false,
  timer: null,
  docKey: null,
  docLegacyKey: null,
  docName: '',
  bookmarks: [],
  settings: loadSettings(),
};

let loadToken = 0;
let toastTimer = null;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function plural(n, forms) {
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

function formatNumber(n) {
  return n.toLocaleString('ru-RU');
}

function formatSpeed(speed) {
  return speed.toFixed(1).replace('.', ',');
}

function makeId() {
  if (globalThis.crypto && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function hashString(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/* ------------------------------------------------------------------ */
/* storage                                                             */
/* ------------------------------------------------------------------ */

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* хранилище может быть недоступно — не критично */
  }
}

function loadSettings() {
  const raw = readJSON(SETTINGS_KEY, {});
  const settings = { ...DEFAULT_SETTINGS };
  if (raw && typeof raw.fontFamily === 'string' && raw.fontFamily.trim()) {
    settings.fontFamily = raw.fontFamily;
  }
  if (raw && Number.isFinite(raw.fontSize)) {
    settings.fontSize = clamp(Math.round(raw.fontSize), 24, 200);
  }
  if (raw && typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)) {
    settings.color = raw.color;
  }
  if (raw && typeof raw.background === 'string' && /^#[0-9a-f]{6}$/i.test(raw.background)) {
    settings.background = raw.background;
  }
  if (raw && Number.isFinite(raw.speed)) {
    settings.speed = clamp(raw.speed, 0.5, 20);
  }
  if (raw && typeof raw.keepScreenOn === 'boolean') {
    settings.keepScreenOn = raw.keepScreenOn;
  }
  if (raw && DISPLAY_MODES.includes(raw.displayMode)) {
    settings.displayMode = raw.displayMode;
  }
  return settings;
}

function loadBookmarks() {
  if (!state.docKey) return [];
  let raw = readJSON(BOOKMARKS_PREFIX + state.docKey, []);
  if ((!Array.isArray(raw) || raw.length === 0) && state.docLegacyKey) {
    const legacy = readJSON(BOOKMARKS_PREFIX + state.docLegacyKey, []);
    if (Array.isArray(legacy) && legacy.length) {
      raw = legacy;
      writeJSON(BOOKMARKS_PREFIX + state.docKey, raw);
    }
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((bm) => bm && Number.isFinite(bm.index) && typeof bm.text === 'string')
    .map((bm) => ({
      id: typeof bm.id === 'string' ? bm.id : makeId(),
      index: Math.max(0, Math.floor(bm.index)),
      text: bm.text,
      createdAt: Number.isFinite(bm.createdAt) ? bm.createdAt : Date.now(),
    }))
    .sort((a, b) => a.index - b.index);
}

function saveBookmarks() {
  if (!state.docKey) return;
  writeJSON(BOOKMARKS_PREFIX + state.docKey, state.bookmarks);
}

/* ------------------------------------------------------------------ */
/* keep screen awake                                                   */
/* ------------------------------------------------------------------ */

/**
 * Не даём телефону гасить экран во время чтения.
 * - В APK: AndroidWakeLock.setKeepScreenOn -> FLAG_KEEP_SCREEN_ON.
 * - В браузере: Wake Lock API (если поддерживается).
 * Экран держится включённым, пока настройка «Не гасить экран» включена и
 * приложение на переднем плане; в фоне блокировка снимается сама.
 */
let nativeWakeLock = null;
let systemWakeLock = null;

function setNativeKeepScreenOn(enabled) {
  try {
    const bridge = globalThis.AndroidWakeLock;
    if (bridge && typeof bridge.setKeepScreenOn === 'function') {
      bridge.setKeepScreenOn(enabled);
      return true;
    }
  } catch {
    /* мост недоступен — не критично */
  }
  return false;
}

async function releaseSystemWakeLock() {
  if (systemWakeLock) {
    try {
      await systemWakeLock.release();
    } catch {
      /* уже освобождён */
    }
    systemWakeLock = null;
  }
}

async function acquireSystemWakeLock() {
  if (!('wakeLock' in navigator) || !navigator.wakeLock) return;
  if (systemWakeLock) return;
  try {
    systemWakeLock = await navigator.wakeLock.request('screen');
    // система может снять блокировку сама (например, при уходе в фон)
    systemWakeLock.addEventListener('release', () => {
      systemWakeLock = null;
    });
  } catch {
    /* браузер мог отказать (экономия заряда, не тот контекст) */
  }
}

function updateKeepScreenOn() {
  const enabled = !!state.settings.keepScreenOn && !document.hidden;

  nativeWakeLock = enabled ? setNativeKeepScreenOn(true) : false;
  if (!enabled) {
    setNativeKeepScreenOn(false);
    nativeWakeLock = null;
  }

  if (enabled && !nativeWakeLock) {
    acquireSystemWakeLock();
  } else {
    releaseSystemWakeLock();
  }
}

/* ------------------------------------------------------------------ */
/* settings                                                            */
/* ------------------------------------------------------------------ */

function applySettings({ persist = true } = {}) {
  const s = state.settings;

  document.documentElement.style.setProperty('--reader-font', s.fontFamily);
  document.documentElement.style.setProperty('--reader-size', `${s.fontSize}px`);
  document.documentElement.style.setProperty('--reader-color', s.color);
  document.documentElement.style.setProperty('--reader-bg', s.background);

  els.fontFamily.value = s.fontFamily;
  els.fontSizeRange.value = String(s.fontSize);
  els.fontSizeValue.textContent = `${s.fontSize} px`;
  els.color.value = s.color;
  els.colorValue.textContent = s.color.toUpperCase();
  els.background.value = s.background;
  els.backgroundValue.textContent = s.background.toUpperCase();
  els.speedRange.value = String(s.speed);
  els.speedValue.textContent = `${formatSpeed(s.speed)} слов/с`;
  els.speedLabel.textContent = `${formatSpeed(s.speed)} слов/с`;
  els.speedHint.textContent = `≈ ${Math.round(s.speed * 60)} слов в минуту`;
  if (els.keepScreenOn) els.keepScreenOn.checked = !!s.keepScreenOn;

  updateDisplayModeUI();
  updateKeepScreenOn();

  if (state.words.length) renderWord();

  if (persist) writeJSON(SETTINGS_KEY, s);
}

function setSpeed(value) {
  state.settings.speed = clamp(Math.round(value * 10) / 10, 0.5, 20);
  applySettings();
  if (state.playing) scheduleNext();
}

/* ------------------------------------------------------------------ */
/* playback                                                            */
/* ------------------------------------------------------------------ */

function updatePlayUI() {
  const playing = state.playing;
  els.playBtn.textContent = playing ? '⏸' : '▶';
  els.playBtn.classList.toggle('playing', playing);
  els.playBtn.setAttribute('aria-label', playing ? 'Пауза' : 'Воспроизвести');

  if (!playing) els.readerHint.textContent = hintText();
}

function hintText() {
  if (!state.words.length) return '';
  if (state.playing) return '';
  if (state.index === 0) return 'Пробел — начать';
  if (state.index >= state.words.length - 1) return 'Конец · R — начать заново';
  return 'Пауза · пробел — продолжить';
}

function updateHint() {
  els.readerHint.textContent = hintText();
}

function renderWord() {
  const hasDoc = state.words.length > 0;
  els.counter.textContent = hasDoc
    ? `${formatNumber(state.index + 1)} / ${formatNumber(state.words.length)}`
    : 'Файл не загружен';
  els.progress.max = String(hasDoc ? state.words.length - 1 : 0);
  els.progress.value = String(hasDoc ? state.index : 0);
  els.progress.disabled = !hasDoc;

  if (isStackMode()) {
    els.word.hidden = true;
    renderStack();
  } else {
    els.wordStack.innerHTML = '';
    els.word.hidden = false;
    els.word.textContent = hasDoc ? state.words[state.index] : '';
    fitWord();
  }
  if (!state.playing) updateHint();
}

function isStackMode() {
  return state.settings.displayMode === 'stack';
}

/**
 * Режим «поток»: все слова одного фиксированного размера.
 * Текущее слово — в центре и яркое, следующие за ним поднимаются
 * снизу вверх, предыдущие уходят наверх; дальние слова бледнее.
 */
function renderStack() {
  const size = state.settings.fontSize;
  // строка примерно на 2/3 ширины экрана -> адекватный базовый размер
  const available = Math.max(80, els.reader.clientWidth - 24);
  const longest = Math.min(available, size * 11);
  let best = size;
  for (let i = Math.max(0, state.index - STACK_RADIUS);
       i <= Math.min(state.words.length - 1, state.index + STACK_RADIUS); i += 1) {
    const w = measureText(state.words[i], size);
    if (w > longest) {
      best = Math.max(12, Math.floor((size * longest) / w));
    }
  }
  els.wordStack.style.fontSize = `${best}px`;
  els.wordStack.style.setProperty('--stack-step', `${Math.round(best * 1.5)}px`);

  const frag = document.createDocumentFragment();
  const from = Math.max(0, state.index - STACK_RADIUS);
  const to = Math.min(state.words.length - 1, state.index + STACK_RADIUS);
  for (let i = from; i <= to; i += 1) {
    const item = document.createElement('div');
    item.className = 'stack-word';
    item.textContent = state.words[i];
    const offset = i - state.index; // <0 — уже прочитано (выше), >0 — впереди (ниже)
    item.dataset.offset = String(offset);
    if (offset === 0) item.classList.add('current');
    else if (offset < 0) item.classList.add('past');
    else item.classList.add('future');
    item.style.transform = `translateY(calc(var(--stack-step) * ${-offset}))`;
    item.style.opacity = offset === 0 ? '1' : String(Math.max(0.12, 0.6 - Math.abs(offset) * 0.16));
    frag.appendChild(item);
  }
  els.wordStack.replaceChildren(frag);
}

const measureCanvas = document.createElement('canvas');

function measureText(text, size) {
  const ctx = measureCanvas.getContext('2d');
  if (!ctx) return text.length * size * 0.5;
  ctx.font = `${size}px ${state.settings.fontFamily}`;
  return ctx.measureText(text).width;
}

function updateDisplayModeUI() {
  const stack = isStackMode();
  els.reader.classList.toggle('stack-mode', stack);
  if (els.displayModeBtn) {
    els.displayModeBtn.textContent = stack ? 'Режим: поток слов' : 'Режим: подгонка по ширине';
  }
  if (els.displayModeHint) {
    els.displayModeHint.textContent = stack
      ? 'Слова одного размера идут потоком снизу вверх. Текущее слово в центре — яркое, остальные бледнее.'
      : 'Короткие слова показываются крупнее — каждое слово подгоняется под ширину экрана.';
  }
}

function toggleDisplayMode() {
  const idx = DISPLAY_MODES.indexOf(state.settings.displayMode);
  state.settings.displayMode = DISPLAY_MODES[(idx + 1) % DISPLAY_MODES.length];
  applySettings();
  toast(isStackMode() ? 'Режим потока слов' : 'Режим подгонки по ширине');
}

/**
 * Если слово не помещается по ширине, уменьшаем только его.
 * Обычные слова при этом сохраняют заданный размер шрифта.
 */
function fitWord() {
  els.word.style.fontSize = '';
  if (!state.words.length) return;

  const available = els.reader.clientWidth - 16;
  const width = els.word.scrollWidth;
  if (width > available && available > 0) {
    const scaled = Math.floor((state.settings.fontSize * available) / width);
    els.word.style.fontSize = `${Math.max(12, scaled)}px`;
  }
}

function scheduleNext() {
  clearTimeout(state.timer);
  const delay = Math.max(30, 1000 / state.settings.speed);
  state.timer = setTimeout(() => {
    state.timer = null;
    if (!state.playing) return;
    if (state.index >= state.words.length - 1) {
      state.playing = false;
      updatePlayUI();
      updateHint();
      return;
    }
    state.index += 1;
    renderWord();
    scheduleNext();
  }, delay);
}

function play() {
  if (!state.words.length || state.playing) return;
  if (state.index >= state.words.length - 1) {
    state.index = 0;
    renderWord();
  }
  state.playing = true;
  updatePlayUI();
  els.readerHint.textContent = '';
  scheduleNext();
}

function pause() {
  clearTimeout(state.timer);
  state.timer = null;
  if (!state.playing) return;
  state.playing = false;
  updatePlayUI();
  updateHint();
}

function seek(index) {
  if (!state.words.length) return;
  state.index = clamp(Math.floor(index), 0, state.words.length - 1);
  renderWord();
  if (state.playing) scheduleNext();
  updateHint();
}

function restart() {
  if (!state.words.length) return;
  pause();
  seek(0);
}

/* ------------------------------------------------------------------ */
/* fullscreen reader                                                   */
/* ------------------------------------------------------------------ */

async function setFocusMode(enabled) {
  document.body.classList.toggle('focus-mode', enabled);
  setNativeFullscreen(enabled);
  renderWord();

  try {
    if (enabled) {
      els.sidebar.classList.remove('open');
      const root = document.documentElement;
      // В APK системные панели прячет Java-мост: DOM-fullscreen в WebView
      // требует собственного WebChromeClient.onShowCustomView и может
      // оставить пустой экран, поэтому там его не используем.
      if (!hasNativeFullscreen() && !document.fullscreenElement && typeof root.requestFullscreen === 'function') {
        await root.requestFullscreen();
        // если за время запроса режим уже выключили — выходим из fullscreen
        if (!document.body.classList.contains('focus-mode') && document.fullscreenElement) {
          await document.exitFullscreen();
        }
      }
    } else if (!hasNativeFullscreen() && document.fullscreenElement && typeof document.exitFullscreen === 'function') {
      await document.exitFullscreen();
    }
  } catch {
    /* браузер может запретить fullscreen — остаётся режим без панелей */
  }

  renderWord();
}

function toggleFocusMode() {
  if (!state.words.length) return;
  setFocusMode(!document.body.classList.contains('focus-mode'));
}

/**
 * В APK доступен Java-мост, который прячет системные панели Android.
 * В обычном браузере его нет — тогда работает только CSS-режим.
 */
function hasNativeFullscreen() {
  try {
    return !!(globalThis.AndroidFullscreen && typeof globalThis.AndroidFullscreen.setFullscreen === 'function');
  } catch {
    return false;
  }
}

function setNativeFullscreen(enabled) {
  try {
    const bridge = globalThis.AndroidFullscreen;
    if (bridge && typeof bridge.setFullscreen === 'function') {
      bridge.setFullscreen(enabled);
    }
  } catch {
    /* мост недоступен — не критично */
  }
}

/**
 * Android-обёртка вызывает это при системной кнопке «Назад»: в
 * полноэкранном режиме сначала выходим из него, а не закрываем приложение.
 * Возвращает true, если нажатие обработано.
 */
globalThis.rsvpHandleBack = () => {
  if (document.body.classList.contains('focus-mode')) {
    setFocusMode(false);
    return true;
  }
  return false;
};

/* ------------------------------------------------------------------ */
/* bookmarks                                                           */
/* ------------------------------------------------------------------ */

function renderBookmarks() {
  els.bookmarks.textContent = '';

  if (!state.docKey) {
    els.bookmarksEmpty.hidden = false;
    els.bookmarksEmpty.textContent = 'Загрузите документ, чтобы добавлять закладки.';
    return;
  }

  const has = state.bookmarks.length > 0;
  els.bookmarksEmpty.hidden = has;
  if (!has) {
    els.bookmarksEmpty.textContent = 'Закладок пока нет. Найдите нужное слово и нажмите «+ Добавить».';
    return;
  }

  const fragment = document.createDocumentFragment();

  for (const bookmark of state.bookmarks) {
    const li = document.createElement('li');
    li.className = 'bookmark';

    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'bookmark-jump';
    jump.title = 'Перейти к закладке';

    const text = document.createElement('span');
    text.className = 'bookmark-text';
    text.textContent = bookmark.text || '…';

    const meta = document.createElement('span');
    meta.className = 'bookmark-meta';
    meta.textContent = `слово ${formatNumber(bookmark.index + 1)}`;

    jump.append(text, meta);
    jump.addEventListener('click', () => {
      pause();
      seek(bookmark.index);
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'bookmark-del';
    del.title = 'Удалить закладку';
    del.setAttribute('aria-label', 'Удалить закладку');
    del.textContent = '✕';
    del.addEventListener('click', () => {
      if (!confirm('Удалить эту закладку?')) return;
      state.bookmarks = state.bookmarks.filter((bm) => bm.id !== bookmark.id);
      saveBookmarks();
      renderBookmarks();
      toast('Закладка удалена');
    });

    li.append(jump, del);
    fragment.append(li);
  }

  els.bookmarks.append(fragment);
}

function addBookmark() {
  if (!state.words.length) return;

  if (state.bookmarks.some((bm) => bm.index === state.index)) {
    toast('На этом слове уже есть закладка');
    return;
  }

  const bookmark = {
    id: makeId(),
    index: state.index,
    text: state.words.slice(state.index, state.index + 8).join(' '),
    createdAt: Date.now(),
  };

  state.bookmarks.push(bookmark);
  state.bookmarks.sort((a, b) => a.index - b.index);
  saveBookmarks();
  renderBookmarks();
  toast('Закладка добавлена');
}

/* ------------------------------------------------------------------ */
/* document loading                                                    */
/* ------------------------------------------------------------------ */

class EmptyDocumentError extends Error {}

const FORMAT_LABELS = {
  pdf: 'PDF',
  docx: 'DOCX',
  doc: 'DOC',
  rtf: 'RTF',
  fb2: 'FB2',
  html: 'HTML',
  mhtml: 'MHTML',
  wordxml: 'Word XML',
  txt: 'TXT',
};

const EMPTY_MESSAGES = {
  pdf: 'В этом PDF не найден текстовый слой. Скорее всего, это скан или изображение.',
  docx: 'В документе Word не найден текст.',
  doc: 'В этом .doc не найден текст. Попробуйте пересохранить документ в .docx.',
  fb2: 'В этой книге FB2 не найден текст.',
  txt: 'Текстовый файл пуст.',
  default: 'В документе не найден текст.',
};

const LOAD_ERROR_MESSAGES = {
  pdf: 'Не удалось открыть PDF. Проверьте, что файл не повреждён.',
  docx: 'Не удалось прочитать DOCX. Возможно, файл повреждён или защищён паролем.',
  doc: 'Не удалось прочитать .doc. Если файл повреждён, защищён паролем или создан очень старой версией Word, сохраните его в .docx.',
  fb2: 'Не удалось прочитать FB2. Возможно, файл повреждён.',
  txt: 'Не удалось прочитать текстовый файл.',
  default: 'Не удалось извлечь текст из документа. Возможно, файл повреждён.',
};

const LOADING_TEXT = {
  pdf: 'Открываем PDF…',
  docx: 'Извлекаем текст из DOCX…',
  doc: 'Извлекаем текст из Word 97–2003…',
  rtf: 'Извлекаем текст из RTF…',
  fb2: 'Извлекаем текст из FB2…',
  html: 'Извлекаем текст из документа…',
  mhtml: 'Извлекаем текст из документа…',
  wordxml: 'Извлекаем текст из Word XML…',
  txt: 'Читаем текстовый файл…',
};

const SUPPORTED_MESSAGE = 'Поддерживаются форматы PDF, DOCX, DOC, RTF, FB2 и TXT';

function detectKind(file) {
  if (!file || typeof file.name !== 'string') return null;
  const name = file.name.toLowerCase();
  const type = (file.type || '').toLowerCase();

  if (name.endsWith('.docx')) return 'docx';
  if (name.endsWith('.doc')) return 'doc';
  if (name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.rtf')) return 'rtf';
  if (name.endsWith('.fb2')) return 'fb2';
  if (name.endsWith('.txt') || name.endsWith('.text')) return 'txt';

  if (type === 'application/pdf') return 'pdf';
  if (type.includes('wordprocessingml.document')) return 'docx';
  if (type === 'application/msword') return 'doc';
  if (type === 'application/rtf' || type === 'text/rtf') return 'rtf';
  if (type.includes('fictionbook') || type === 'application/fb2') return 'fb2';
  if (type.startsWith('text/plain')) return 'txt';
  return null;
}

function isSupported(file) {
  return detectKind(file) !== null;
}

function cleanText(raw) {
  return raw
    .replace(/\u00ad/g, '')
    .replace(/(\p{L})-\s*\n\s*(?=\p{Ll})/gu, '$1')
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Собирает текст страницы, ориентируясь на координаты текстовых фрагментов:
 * так не появляются лишние пробелы внутри слов, которые PDF-парсер
 * иногда отдаёт несколькими кусками.
 */
function pageToText(items) {
  let out = '';
  let prev = null;

  for (const item of items) {
    if (typeof item.str !== 'string') continue;

    if (item.str) {
      const height = Math.abs(item.transform[3]) || item.height || 10;
      const x = item.transform[4];
      const y = item.transform[5];

      if (prev) {
        if (Math.abs(y - prev.y) > height * 0.6) {
          out += '\n';
        } else {
          const gap = x - (prev.x + prev.width);
          if (gap > height * 0.18) out += ' ';
        }
      }

      out += item.str;
      prev = { x, y, width: item.width || 0 };
    }

    if (item.hasEOL) {
      out += '\n';
      prev = null;
    }
  }

  return out;
}

function showLoading(text, progress) {
  els.loading.hidden = false;
  els.dropzone.hidden = true;
  els.reader.hidden = true;
  els.loadingText.textContent = text;
  if (Number.isFinite(progress)) {
    els.loadingBar.style.width = `${clamp(progress, 0, 1) * 100}%`;
  }
}

function showDropzoneError(message) {
  els.dropzoneError.textContent = message;
  els.dropzoneError.hidden = false;
}

function failLoad(message) {
  els.loading.hidden = true;
  if (state.words.length) {
    enableControls(true);
    els.reader.hidden = false;
    els.dropzone.hidden = true;
    toast(message, true);
  } else {
    els.stage.classList.remove('has-doc');
    els.reader.hidden = true;
    els.dropzone.hidden = false;
    showDropzoneError(message);
  }
}

function enableControls(enabled) {
  els.playBtn.disabled = !enabled;
  els.restartBtn.disabled = !enabled;
  els.focusBtn.disabled = !enabled;
  els.progress.disabled = !enabled;
  els.addBookmark.disabled = !enabled;
}

function startDocument(file, words) {
  state.playing = false;
  state.words = words;
  state.index = 0;
  state.docName = file.name;
  // Ключ закладок не включает дату файла: в Android WebView у content://
  // дата может меняться при каждом открытии. Старый ключ с датой читаем
  // один раз для совместимости и переносим закладки на новый.
  state.docKey = hashString(`${file.name}|${file.size}|${words.length}`);
  state.docLegacyKey = file.lastModified
    ? hashString(`${file.name}|${file.size}|${file.lastModified}|${words.length}`)
    : null;
  state.bookmarks = loadBookmarks();

  els.stage.classList.add('has-doc');
  els.loading.hidden = true;
  els.dropzone.hidden = true;
  els.dropzoneError.hidden = true;
  els.reader.hidden = false;

  const count = `${formatNumber(words.length)} ${plural(words.length, ['слово', 'слова', 'слов'])}`;
  els.docInfo.textContent = `${file.name} · ${count}`;
  els.docInfo.title = file.name;
  document.title = `${file.name} — RSVP Reader`;

  enableControls(true);
  renderWord();
  renderBookmarks();
  updatePlayUI();
  toast(`Готово: ${count}`);
}

function detectUtf16WithoutBom(bytes) {
  const limit = Math.min(bytes.length, 4096) & ~1;
  if (limit < 4) return null;

  const pairs = limit / 2;
  let evenZero = 0;
  let oddZero = 0;

  for (let i = 0; i < pairs; i += 1) {
    if (bytes[i * 2] === 0) evenZero += 1;
    if (bytes[i * 2 + 1] === 0) oddZero += 1;
  }

  if (oddZero / pairs > 0.35 && evenZero / pairs < 0.03) return 'utf-16le';
  if (evenZero / pairs > 0.35 && oddZero / pairs < 0.03) return 'utf-16be';
  return null;
}

function decodeTextFile(buffer) {
  const bytes = new Uint8Array(buffer);

  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }

  const utf16 = detectUtf16WithoutBom(bytes);
  if (utf16) return new TextDecoder(utf16).decode(bytes);

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // старые русские .txt часто сохранены в Windows-1251
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

function bytesToLatin1(bytes) {
  let out = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return out;
}

function tokenizeText(text) {
  const tokens = text
    .replace(/\ufeff/g, '')
    .replace(/\u00ad/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  // Тире не показываем отдельным кадром: оно показывается со следующим словом.
  const words = [];
  let pendingDash = '';
  for (const token of tokens) {
    if (/^[—–―‒]+[.,;:!?…»)]*$/.test(token)) {
      pendingDash = pendingDash ? `${pendingDash} ${token}` : token;
      continue;
    }
    words.push(pendingDash ? `${pendingDash} ${token}` : token);
    pendingDash = '';
  }
  // Тире в самом конце текста показываем как есть.
  if (pendingDash) words.push(pendingDash);
  return words;
}

async function extractPdfWords(file, token) {
  const buffer = await file.arrayBuffer();
  const task = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    standardFontDataUrl: STANDARD_FONTS_URL,
    cMapUrl: CMAPS_URL,
    cMapPacked: true,
  });

  task.onProgress = ({ loaded, total }) => {
    if (token !== loadToken) return;
    if (total > 0) showLoading('Загрузка PDF…', loaded / total);
  };

  const words = [];

  try {
    const pdf = await task.promise;

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      if (token !== loadToken) return null;

      showLoading(`Извлекаем текст: страница ${pageNumber} из ${pdf.numPages}`, (pageNumber - 1) / pdf.numPages);

      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const pageWords = cleanText(pageToText(content.items)).split(' ').filter(Boolean);

      for (const word of pageWords) words.push(word);

      page.cleanup();

      // даём браузеру перерисовать индикатор прогресса
      if (pageNumber % 3 === 0) await tick();
    }
  } finally {
    task.destroy().catch(() => {});
  }

  return words;
}

async function extractDocxWords(file) {
  const mammoth = globalThis.mammoth;
  if (!mammoth || typeof mammoth.extractRawText !== 'function') {
    throw new Error('MAMMOTH_UNAVAILABLE');
  }

  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.extractRawText({ arrayBuffer });
  return tokenizeText(result && typeof result.value === 'string' ? result.value : '');
}

async function extractDocWords(file) {
  const buffer = await file.arrayBuffer();
  const text = extractLegacyDocText(new Uint8Array(buffer), globalThis.CFB);
  return tokenizeText(text);
}

async function extractRtfWords(file) {
  const buffer = await file.arrayBuffer();
  const raw = bytesToLatin1(new Uint8Array(buffer));
  return tokenizeText(extractRtfText(raw));
}

async function extractFb2Words(file) {
  const buffer = await file.arrayBuffer();
  return tokenizeText(extractFb2Text(decodeTextFile(buffer)));
}

async function extractHtmlWords(file) {
  const buffer = await file.arrayBuffer();
  return tokenizeText(extractHtmlText(decodeTextFile(buffer)));
}

async function extractMhtmlWords(file) {
  const buffer = await file.arrayBuffer();
  const html = extractMhtmlText(new Uint8Array(buffer));
  return tokenizeText(extractHtmlText(html));
}

async function extractWordXmlWords(file) {
  const buffer = await file.arrayBuffer();
  return tokenizeText(extractWordXmlText(decodeTextFile(buffer)));
}

async function extractTxtWords(file) {
  const buffer = await file.arrayBuffer();
  return tokenizeText(decodeTextFile(buffer));
}

function messageForError(kind, error) {
  if (error instanceof EmptyDocumentError) {
    return EMPTY_MESSAGES[kind] || EMPTY_MESSAGES.default;
  }
  if (error && error.name === 'DocFormatError') {
    if (error.code === 'DOC_ENCRYPTED') return error.message;
    if (error.code === 'DOC_NO_TEXT') return EMPTY_MESSAGES.doc;
    if (error.code === 'DOC_NO_WORD_STREAM' || error.code === 'DOC_BAD_FIB') {
      return 'Этот файл не является документом Word или повреждён. Откройте его в Word и сохраните как .docx.';
    }
    return LOAD_ERROR_MESSAGES.doc;
  }
  return LOAD_ERROR_MESSAGES[kind] || LOAD_ERROR_MESSAGES.default;
}

async function handleFile(file) {
  if (!file) return;

  // при загрузке нового файла возвращаем обычный вид,
  // чтобы были видны индикатор загрузки и сообщения об ошибках
  if (document.body.classList.contains('focus-mode')) setFocusMode(false);

  const token = ++loadToken;
  pause();
  enableControls(false);
  els.dropzoneError.hidden = true;
  els.loadingBar.style.width = '0%';
  showLoading('Открываем файл…', 0);

  let kind = null;
  try {
    // формат определяем по содержимому: под именем .doc часто скрывается
    // DOCX, RTF, HTML или обычный текст
    await tick();
    const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
    kind = sniffFormat(file, head);
  } catch (error) {
    console.error('Не удалось определить формат файла:', error);
  }

  if (token !== loadToken) return;

  if (!kind) {
    failLoad(SUPPORTED_MESSAGE);
    return;
  }

  const label = FORMAT_LABELS[kind];
  showLoading(LOADING_TEXT[kind] || 'Открываем документ…', 0);

  try {
    // даём браузеру показать индикатор до синхронного разбора
    await tick();

    let words;
    if (kind === 'pdf') {
      words = await extractPdfWords(file, token);
    } else if (kind === 'docx') {
      showLoading('Извлекаем текст из Word…', 0.5);
      words = await extractDocxWords(file);
    } else if (kind === 'doc') {
      showLoading('Извлекаем текст из Word 97–2003…', 0.5);
      words = await extractDocWords(file);
    } else if (kind === 'rtf') {
      showLoading('Извлекаем текст из RTF…', 0.5);
      words = await extractRtfWords(file);
    } else if (kind === 'fb2') {
      showLoading('Извлекаем текст из FB2…', 0.5);
      words = await extractFb2Words(file);
    } else if (kind === 'html') {
      showLoading('Извлекаем текст из документа…', 0.5);
      words = await extractHtmlWords(file);
    } else if (kind === 'mhtml') {
      showLoading('Извлекаем текст из документа…', 0.5);
      words = await extractMhtmlWords(file);
    } else if (kind === 'wordxml') {
      showLoading('Извлекаем текст из Word XML…', 0.5);
      words = await extractWordXmlWords(file);
    } else {
      showLoading('Читаем текстовый файл…', 0.5);
      words = await extractTxtWords(file);
    }

    if (token !== loadToken) return;
    if (!words || !words.length) throw new EmptyDocumentError();

    startDocument(file, words);
  } catch (error) {
    if (token !== loadToken) return;
    const expected =
      error instanceof EmptyDocumentError ||
      (error && (error.name === 'DocFormatError' || error.name === 'Fb2FormatError'));
    if (!expected) console.error(`Не удалось загрузить ${label}:`, error);
    failLoad(`«${file.name}»: ${messageForError(kind, error)}`);
  }
}

/* ------------------------------------------------------------------ */
/* toast                                                               */
/* ------------------------------------------------------------------ */

function toast(message, isError = false) {
  els.toast.textContent = message;
  els.toast.classList.toggle('error', isError);
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2800);
}

/* ------------------------------------------------------------------ */
/* events                                                              */
/* ------------------------------------------------------------------ */

function bindEvents() {
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files && els.fileInput.files[0];
    els.fileInput.value = '';
    if (file) handleFile(file);
  });

  let dragDepth = 0;

  els.stage.addEventListener('dragenter', (event) => {
    event.preventDefault();
    dragDepth += 1;
    els.stage.classList.add('dragover');
  });

  els.stage.addEventListener('dragover', (event) => {
    event.preventDefault();
  });

  els.stage.addEventListener('dragleave', (event) => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.stage.classList.remove('dragover');
  });

  els.stage.addEventListener('drop', (event) => {
    event.preventDefault();
    dragDepth = 0;
    els.stage.classList.remove('dragover');

    const file = Array.from(event.dataTransfer?.files || []).find(isSupported);
    if (file) {
      handleFile(file);
    } else {
      els.dropzoneError.hidden = true;
      toast(SUPPORTED_MESSAGE, true);
    }
  });

  // не даём браузеру открыть файл, брошенный мимо зоны
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());

  els.playBtn.addEventListener('click', () => {
    if (state.playing) pause();
    else play();
  });

  els.restartBtn.addEventListener('click', restart);
  els.focusBtn.addEventListener('click', toggleFocusMode);
  els.focusExit.addEventListener('click', () => setFocusMode(false));

  els.progress.addEventListener('input', () => {
    pause();
    seek(Number(els.progress.value));
  });

  els.reader.addEventListener('click', () => {
    if (!state.words.length) return;
    if (state.playing) pause();
    else play();
  });

  els.addBookmark.addEventListener('click', addBookmark);

  els.fontFamily.addEventListener('change', () => {
    state.settings.fontFamily = els.fontFamily.value || DEFAULT_SETTINGS.fontFamily;
    applySettings();
  });

  els.fontSizeRange.addEventListener('input', () => {
    state.settings.fontSize = clamp(Math.round(Number(els.fontSizeRange.value)), 24, 200);
    applySettings();
  });

  els.color.addEventListener('input', () => {
    state.settings.color = els.color.value;
    applySettings();
  });

  els.background.addEventListener('input', () => {
    state.settings.background = els.background.value;
    applySettings();
  });

  els.speedRange.addEventListener('input', () => {
    setSpeed(Number(els.speedRange.value) || DEFAULT_SETTINGS.speed);
  });

  if (els.displayModeBtn) {
    els.displayModeBtn.addEventListener('click', toggleDisplayMode);
  }

  if (els.keepScreenOn) {
    els.keepScreenOn.addEventListener('change', () => {
      state.settings.keepScreenOn = els.keepScreenOn.checked;
      applySettings();
      toast(state.settings.keepScreenOn
        ? 'Экран не будет гаснуть во время чтения'
        : 'Обычное отключение экрана включено');
    });
  }

  els.sidebarToggle.addEventListener('click', () => {
    els.sidebar.classList.toggle('open');
  });

  els.sidebarClose.addEventListener('click', () => {
    els.sidebar.classList.remove('open');
  });

  document.addEventListener('keydown', (event) => {
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.code === 'Space') {
      if (!state.words.length) return;
      // на кнопке пробел должен нажимать саму кнопку
      if (tag === 'BUTTON') return;
      event.preventDefault();
      if (state.playing) pause();
      else play();
      return;
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      setSpeed(state.settings.speed + (event.key === 'ArrowUp' ? 0.5 : -0.5));
      return;
    }

    if (!state.words.length) return;

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      pause();
      seek(state.index + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      pause();
      seek(state.index - 1);
    } else if (event.code === 'KeyB') {
      event.preventDefault();
      addBookmark();
    } else if (event.code === 'KeyR') {
      event.preventDefault();
      restart();
    } else if (event.code === 'KeyM') {
      event.preventDefault();
      toggleDisplayMode();
    } else if (event.code === 'KeyF') {
      event.preventDefault();
      toggleFocusMode();
    }
  });

  // после клика по кнопке снимаем фокус, чтобы пробел не «нажимал» её повторно
  document.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (button) button.blur();
  });

  // не продолжаем чтение, пока вкладка скрыта
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pause();
    } else {
      // после возврата из фона системные панели могли появиться снова
      if (document.body.classList.contains('focus-mode')) {
        setNativeFullscreen(true);
      }
      // в фоне браузер/система снимают блокировку — восстанавливаем её
      updateKeepScreenOn();
    }
  });

  // выход из полноэкранного режима по Esc тоже возвращает обычный вид
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
      document.body.classList.remove('focus-mode');
      setNativeFullscreen(false);
    }
    renderWord();
  });

  // после изменения размера окна или выхода из fullscreen
  // пересчитываем размер слова, чтобы оно снова помещалось
  window.addEventListener('resize', () => {
    if (state.words.length) renderWord();
  });
}

/* ------------------------------------------------------------------ */
/* init                                                                */
/* ------------------------------------------------------------------ */

applySettings({ persist: false });
enableControls(false);
renderWord();
renderBookmarks();
bindEvents();
