import JSZip from 'jszip';
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js';
import sqlWasmUrl from 'sql.js/dist/sql-wasm-browser.wasm?url';
import { db } from '../../db/database';
import type {
  CardRecord,
  CardType,
  DeckRecord,
  FsrsRatingValue,
  FsrsStateValue,
  ImportProgress,
  ImportSummary,
  MediaRecord,
  RevlogRecord,
} from '../../types/study';
import {
  extractClozeIndices,
  extractImageRefs,
  extractSoundRefs,
  htmlToPlainText,
  normalizeMediaFilename,
  sanitizeCardHtml,
} from '../../utils/cardRender';
import { createInitialFsrsFields, replayHistoryIntoFsrsCard } from '../fsrsService';
import {
  decodeAnkiMediaManifest,
  extractProtobufTemplateStrings,
  maybeDecompressZstd,
} from './protobufMedia';
import {
  mapVocabularyFields,
  shouldMapAsVocabularyNote,
  type NoteFieldEntry,
} from './fieldMapper';

const MAX_APKG_SIZE_BYTES = 500 * 1024 * 1024; // 500 MB safety cap
const FIELD_SEPARATOR = '\u001f';
const SQLITE_HEADER_MAGIC = 'SQLite format 3\0';
const MIN_VALID_REVLOG_MS = 946684800000; // 2000-01-01T00:00:00Z

let sqlJsPromise: Promise<SqlJsStatic> | null = null;

function resolveInitSqlJsFn(): typeof initSqlJs {
  if (typeof initSqlJs === 'function') {
    return initSqlJs;
  }
  const wrapped = initSqlJs as unknown as { default?: typeof initSqlJs };
  if (wrapped && typeof wrapped.default === 'function') {
    return wrapped.default;
  }
  throw new Error('SQLite WASM loader could not be initialized.');
}

async function getSqlJs(): Promise<SqlJsStatic> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      const initFn = resolveInitSqlJsFn();
      const response = await fetch(sqlWasmUrl, { credentials: 'same-origin' });
      if (!response.ok) {
        throw new Error(`Failed to load SQLite WASM module (HTTP ${response.status}).`);
      }
      const wasmBuffer = await response.arrayBuffer();
      const wasmBytes = new Uint8Array(wasmBuffer);
      // Verify WebAssembly binary magic bytes (\0asm)
      if (
        wasmBytes.length < 4 ||
        wasmBytes[0] !== 0x00 ||
        wasmBytes[1] !== 0x61 ||
        wasmBytes[2] !== 0x73 ||
        wasmBytes[3] !== 0x6d
      ) {
        throw new Error('Loaded SQLite WASM asset is invalid or corrupted.');
      }
      return initFn({
        wasmBinary: wasmBuffer,
        locateFile: () => sqlWasmUrl,
      });
    })().catch((err) => {
      sqlJsPromise = null;
      throw err;
    });
  }
  return sqlJsPromise;
}

function isAsciiWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d;
}

function isAsciiIdentChar(byte: number): boolean {
  return (
    (byte >= 0x30 && byte <= 0x39) ||
    (byte >= 0x41 && byte <= 0x5a) ||
    (byte >= 0x61 && byte <= 0x7a) ||
    byte === 0x5f
  );
}

function matchesAsciiInsensitive(bytes: Uint8Array, offset: number, lowerAscii: string): boolean {
  if (offset + lowerAscii.length > bytes.length) return false;
  for (let i = 0; i < lowerAscii.length; i++) {
    let b = bytes[offset + i];
    if (b >= 0x41 && b <= 0x5a) b += 32;
    if (b !== lowerAscii.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Prepares raw SQLite bytes for in-memory sql.js:
 * 1. Validates the SQLite 3 magic header.
 * 2. Normalizes WAL-mode header bytes (2 -> 1) so sql.js can read in-memory buffers.
 * 3. Replaces Anki's custom `COLLATE unicase` with equal-length `COLLATE nocase `
 *    so Schema 18 WITHOUT ROWID tables and unique indexes never fail in sql.js.
 */
function prepareSqliteBytesForSqlJs(rawBytes: Uint8Array): Uint8Array {
  if (rawBytes.length < 100) {
    throw new Error('Collection database is truncated or empty.');
  }
  for (let i = 0; i < SQLITE_HEADER_MAGIC.length; i++) {
    if (rawBytes[i] !== SQLITE_HEADER_MAGIC.charCodeAt(i)) {
      throw new Error('Collection file is not a valid SQLite 3 database.');
    }
  }

  const copy = new Uint8Array(rawBytes.byteLength);
  copy.set(rawBytes);

  // Switch WAL file format version (2) to legacy rollback journal (1) for read-only in-memory sql.js
  if (copy[18] === 2) copy[18] = 1;
  if (copy[19] === 2) copy[19] = 1;

  // Replace ASCII `collate <ws> unicase` -> `collate <ws> nocase ` (exact same 7-byte length)
  const nocaseReplacement = [0x6e, 0x6f, 0x63, 0x61, 0x73, 0x65, 0x20]; // "nocase "
  for (let i = 0; i <= copy.length - 15; i++) {
    if (!matchesAsciiInsensitive(copy, i, 'collate')) continue;
    if (i > 0 && isAsciiIdentChar(copy[i - 1])) continue;
    let j = i + 7;
    if (j >= copy.length || !isAsciiWhitespace(copy[j])) continue;
    while (j < copy.length && isAsciiWhitespace(copy[j])) j++;
    if (!matchesAsciiInsensitive(copy, j, 'unicase')) continue;
    const afterIdx = j + 7;
    if (afterIdx < copy.length && isAsciiIdentChar(copy[afterIdx])) continue;

    for (let k = 0; k < 7; k++) {
      copy[j + k] = nocaseReplacement[k];
    }
    i = afterIdx;
  }

  return copy;
}

function findZipEntriesByBasename(zip: JSZip, targetBasenameLower: string): JSZip.JSZipObject[] {
  const matches: JSZip.JSZipObject[] = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const cleaned = entry.name.replace(/\\/g, '/').replace(/^(\.\/|\/)+/, '');
    const base = cleaned.split('/').pop()?.toLowerCase() ?? '';
    if (base === targetBasenameLower) {
      matches.push(entry);
    }
  }
  // Prefer root-level entries first
  matches.sort((a, b) => a.name.split('/').length - b.name.split('/').length);
  return matches;
}

function getZipEntryDirPrefix(entryName: string): string {
  const normalized = entryName.replace(/\\/g, '/');
  const slashIdx = normalized.lastIndexOf('/');
  return slashIdx === -1 ? '' : normalized.slice(0, slashIdx + 1);
}

function findMediaZipEntry(zip: JSZip, zipKey: string, dirPrefix: string): JSZip.JSZipObject | null {
  const direct = zip.file(zipKey);
  if (direct && !direct.dir) return direct;
  if (dirPrefix) {
    const prefixed = zip.file(`${dirPrefix}${zipKey}`);
    if (prefixed && !prefixed.dir) return prefixed;
  }
  const dotRelative = zip.file(`./${zipKey}`);
  if (dotRelative && !dotRelative.dir) return dotRelative;
  return null;
}

interface ParsedNoteModel {
  id: string;
  name: string;
  isCloze: boolean;
  fieldNames: string[];
  templates: Array<{
    name: string;
    qfmt: string;
    afmt: string;
  }>;
}

function guessMimeType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

function tableExists(sqlite: SqlJsDatabase, tableName: string): boolean {
  const stmt = sqlite.prepare(
    'SELECT name FROM sqlite_master WHERE type = ? AND name = ? LIMIT 1',
  );
  try {
    stmt.bind(['table', tableName]);
    return stmt.step();
  } finally {
    stmt.free();
  }
}

function loadDecksMap(sqlite: SqlJsDatabase, fallbackName: string): Map<string, string> {
  const map = new Map<string, string>();

  // Modern Anki 2.1.50+ (Schema 18+) stores decks in a dedicated `decks` table
  if (tableExists(sqlite, 'decks')) {
    try {
      const stmt = sqlite.prepare('SELECT id, name FROM decks');
      try {
        while (stmt.step()) {
          const row = stmt.getAsObject();
          const id = String(row.id ?? '');
          const rawName = String(row.name ?? '').replace(/\u001f/g, ' :: ').trim();
          if (id && rawName) {
            map.set(id, rawName);
          }
        }
      } finally {
        stmt.free();
      }
    } catch {
      // Fall through to legacy col.decks JSON
    }
  }

  // Legacy Anki stores decks as JSON in `col.decks`
  if (map.size === 0 && tableExists(sqlite, 'col')) {
    const stmt = sqlite.prepare('SELECT decks FROM col LIMIT 1');
    try {
      if (stmt.step()) {
        const row = stmt.getAsObject();
        if (typeof row.decks === 'string' && row.decks.trim().startsWith('{')) {
          const parsed = JSON.parse(row.decks) as Record<string, { name?: string }>;
          for (const [id, info] of Object.entries(parsed)) {
            if (info && typeof info.name === 'string' && info.name.trim()) {
              map.set(id, info.name.trim());
            }
          }
        }
      }
    } catch {
      // Ignore malformed JSON
    } finally {
      stmt.free();
    }
  }

  if (map.size === 0) {
    map.set('1', fallbackName);
  }
  return map;
}

function loadNoteModels(sqlite: SqlJsDatabase): Map<string, ParsedNoteModel> {
  const models = new Map<string, ParsedNoteModel>();

  // Modern Anki Schema 18+ tables: notetypes, fields, templates
  if (
    tableExists(sqlite, 'notetypes') &&
    tableExists(sqlite, 'fields') &&
    tableExists(sqlite, 'templates')
  ) {
    try {
      const ntStmt = sqlite.prepare('SELECT id, name FROM notetypes');
      try {
        while (ntStmt.step()) {
          const row = ntStmt.getAsObject();
          const id = String(row.id ?? '');
          const name = String(row.name ?? 'Note');
          if (id) {
            models.set(id, {
              id,
              name,
              isCloze: name.toLowerCase().includes('cloze'),
              fieldNames: [],
              templates: [],
            });
          }
        }
      } finally {
        ntStmt.free();
      }

      const rawFieldsByNt = new Map<string, Array<{ ord: number; name: string }>>();
      const fieldStmt = sqlite.prepare('SELECT ntid, ord, name FROM fields');
      try {
        while (fieldStmt.step()) {
          const row = fieldStmt.getAsObject();
          const ntid = String(row.ntid ?? '');
          if (!models.has(ntid)) continue;
          const list = rawFieldsByNt.get(ntid) ?? [];
          list.push({ ord: Number(row.ord ?? list.length), name: String(row.name ?? '') });
          rawFieldsByNt.set(ntid, list);
        }
      } finally {
        fieldStmt.free();
      }
      for (const [ntid, list] of rawFieldsByNt.entries()) {
        const model = models.get(ntid);
        if (!model) continue;
        list.sort((a, b) => a.ord - b.ord);
        model.fieldNames = list.map((f) => f.name);
      }

      const rawTemplatesByNt = new Map<
        string,
        Array<{ ord: number; name: string; qfmt: string; afmt: string }>
      >();
      const tmplStmt = sqlite.prepare('SELECT ntid, ord, name, config FROM templates');
      try {
        while (tmplStmt.step()) {
          const row = tmplStmt.getAsObject();
          const ntid = String(row.ntid ?? '');
          const model = models.get(ntid);
          if (!model) continue;
          let qfmt = '';
          let afmt = '';
          if (row.config instanceof Uint8Array) {
            const extracted = extractProtobufTemplateStrings(row.config);
            qfmt = extracted[0] ?? '';
            afmt = extracted[1] ?? '';
          }
          if (qfmt.includes('{{cloze:')) {
            model.isCloze = true;
          }
          const list = rawTemplatesByNt.get(ntid) ?? [];
          list.push({
            ord: Number(row.ord ?? list.length),
            name: String(row.name ?? 'Card'),
            qfmt,
            afmt,
          });
          rawTemplatesByNt.set(ntid, list);
        }
      } finally {
        tmplStmt.free();
      }
      for (const [ntid, list] of rawTemplatesByNt.entries()) {
        const model = models.get(ntid);
        if (!model) continue;
        list.sort((a, b) => a.ord - b.ord);
        model.templates = list.map((t) => ({ name: t.name, qfmt: t.qfmt, afmt: t.afmt }));
      }
    } catch {
      // Fall through to legacy col.models JSON if Schema 18 query fails
      models.clear();
    }
  }

  // Legacy Anki `col.models` JSON
  if (models.size === 0 && tableExists(sqlite, 'col')) {
    const stmt = sqlite.prepare('SELECT models FROM col LIMIT 1');
    try {
      if (stmt.step()) {
        const row = stmt.getAsObject();
        if (typeof row.models === 'string' && row.models.trim().startsWith('{')) {
          const parsed = JSON.parse(row.models) as Record<
            string,
            {
              name?: string;
              type?: number;
              flds?: Array<{ name?: string; ord?: number }>;
              tmpls?: Array<{ name?: string; qfmt?: string; afmt?: string; ord?: number }>;
            }
          >;
          for (const [id, m] of Object.entries(parsed)) {
            const flds = [...(m.flds ?? [])].sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
            const tmpls = [...(m.tmpls ?? [])].sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0));
            models.set(id, {
              id,
              name: m.name ?? 'Note',
              isCloze: m.type === 1 || (m.name ?? '').toLowerCase().includes('cloze'),
              fieldNames: flds.map((f) => f.name ?? ''),
              templates: tmpls.map((t) => ({
                name: t.name ?? 'Card',
                qfmt: t.qfmt ?? '',
                afmt: t.afmt ?? '',
              })),
            });
          }
        }
      }
    } catch {
      // Ignore malformed JSON
    } finally {
      stmt.free();
    }
  }

  return models;
}

function renderMustacheTemplate(
  template: string,
  fieldMap: Map<string, string>,
  frontRendered?: string,
): { rendered: string; typeInFieldName: string | null } {
  let typeInFieldName: string | null = null;
  let output = template;

  if (frontRendered !== undefined) {
    output = output.replace(/\{\{FrontSide\}\}/gi, frontRendered);
  }

  // Handle simple positive/negative section conditionals: {{#Field}}...{{/Field}} and {{^Field}}...{{/Field}}
  output = output.replace(
    /\{\{([#^])([^}]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g,
    (_full, prefix: string, rawKey: string, inner: string) => {
      const key = rawKey.trim();
      const val = (fieldMap.get(key) ?? '').trim();
      const hasContent = val.length > 0;
      if (prefix === '#') {
        return hasContent ? inner : '';
      }
      return hasContent ? '' : inner;
    },
  );

  // Replace field placeholders including filters like {{type:Word}}, {{cloze:Text}}, {{hint:Extra}}, {{furigana:Reading}}
  output = output.replace(/\{\{([^}]+)\}\}/g, (_full, rawExpr: string) => {
    const expr = rawExpr.trim();
    if (expr.startsWith('!') || expr.startsWith('/') || expr.startsWith('#') || expr.startsWith('^')) {
      return '';
    }
    if (expr === 'Tags' || expr === 'Deck' || expr === 'Subdeck' || expr === 'Card' || expr === 'Type') {
      return '';
    }

    const colonIdx = expr.lastIndexOf(':');
    if (colonIdx !== -1) {
      const filter = expr.slice(0, colonIdx).toLowerCase();
      const fieldName = expr.slice(colonIdx + 1).trim();
      const fieldValue = fieldMap.get(fieldName) ?? '';
      if (filter.includes('type')) {
        typeInFieldName = fieldName;
        return '';
      }
      if (filter.includes('text')) {
        return htmlToPlainText(fieldValue);
      }
      return fieldValue;
    }

    return fieldMap.get(expr) ?? '';
  });

  return { rendered: output.trim(), typeInFieldName };
}

function mapAnkiRevlogTypeToState(ankiType: number): FsrsStateValue {
  // Anki revlog.type: 0=learn, 1=review, 2=relearn, 3=cram/filtered
  if (ankiType === 1) return 2;
  if (ankiType === 2) return 3;
  return 1;
}

export async function importApkgFile(
  file: File,
  onProgress?: (progress: ImportProgress) => void,
): Promise<ImportSummary> {
  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith('.apkg') && !lowerName.endsWith('.colpkg')) {
    throw new Error('Please choose a valid Anki .apkg or .colpkg package file.');
  }
  if (file.size === 0) {
    throw new Error('The selected Anki package file is empty.');
  }
  if (file.size > MAX_APKG_SIZE_BYTES) {
    throw new Error('This package exceeds the 500 MB client-side safety limit.');
  }

  const report = (stage: ImportProgress['stage'], message: string, percent: number) => {
    onProgress?.({ stage, message, percent });
  };

  report('unzipping', 'Unpacking .apkg archive in browser memory...', 10);
  const arrayBuffer = await file.arrayBuffer();
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(arrayBuffer);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Unable to unzip this .apkg archive (${detail}).`);
  }

  // Locate collection database candidates in priority order: collection.anki21b > collection.anki21 > collection.anki2
  const dbCandidates: Array<{
    format: ImportSummary['formatDetected'];
    entry: JSZip.JSZipObject;
  }> = [];
  for (const [filename, format] of [
    ['collection.anki21b', 'anki21b'],
    ['collection.anki21', 'anki21'],
    ['collection.anki2', 'anki2'],
  ] as const) {
    const found = findZipEntriesByBasename(zip, filename);
    if (found.length > 0) {
      dbCandidates.push({ format, entry: found[0] });
    }
  }

  if (dbCandidates.length === 0) {
    throw new Error(
      'No Anki collection database (collection.anki21b, .anki21, or .anki2) was found inside this archive.',
    );
  }

  report('database', 'Initializing SQLite engine...', 22);
  let SQL: SqlJsStatic;
  try {
    SQL = await getSqlJs();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to initialize the in-browser SQLite engine (${detail}).`);
  }

  let sqlite: SqlJsDatabase | null = null;
  let formatDetected: ImportSummary['formatDetected'] = dbCandidates[0].format;
  let dbDirPrefix = '';
  const openErrors: string[] = [];

  for (const candidate of dbCandidates) {
    report('database', `Reading ${candidate.format} SQLite database...`, 28);
    try {
      const rawDbBytes = await candidate.entry.async('uint8array');
      const decompressed = maybeDecompressZstd(rawDbBytes);
      const preparedBytes = prepareSqliteBytesForSqlJs(decompressed);
      const opened = new SQL.Database(preparedBytes);
      if (!tableExists(opened, 'notes') || !tableExists(opened, 'cards')) {
        opened.close();
        openErrors.push(`${candidate.format}: missing notes/cards tables`);
        continue;
      }
      sqlite = opened;
      formatDetected = candidate.format;
      dbDirPrefix = getZipEntryDirPrefix(candidate.entry.name);
      break;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      openErrors.push(`${candidate.format}: ${detail}`);
    }
  }

  if (!sqlite) {
    throw new Error(
      `Failed to open the Anki SQLite collection database (${openErrors.join('; ')}).`,
    );
  }

  try {
    const fallbackDeckName = file.name.replace(/\.(apkg|colpkg)$/i, '').trim() || 'Imported Anki Deck';
    const decksMap = loadDecksMap(sqlite, fallbackDeckName);
    const modelsMap = loadNoteModels(sqlite);

    // 1. Decode media manifest (supports modern zstd Protobuf MediaEntries and legacy JSON)
    report('media', 'Decoding media manifest and extracting audio/images...', 46);
    const mediaEntries = findZipEntriesByBasename(zip, 'media');
    const mediaEntry = mediaEntries[0] ?? null;
    let mediaManifest: Record<string, string> = {};
    if (mediaEntry) {
      try {
        const rawMediaManifest = await mediaEntry.async('uint8array');
        mediaManifest = decodeAnkiMediaManifest(rawMediaManifest);
      } catch (err) {
        console.warn('[Lexicon] Media manifest could not be decoded; continuing without embedded media.', err);
        mediaManifest = {};
      }
    }

    // 2. Read notes
    report('cards', 'Reading notes, cards, and review logs...', 62);
    const notesById = new Map<
      string,
      { mid: string; fields: string[]; tags: string[] }
    >();
    const noteStmt = sqlite.prepare('SELECT id, mid, flds, tags FROM notes');
    try {
      while (noteStmt.step()) {
        const row = noteStmt.getAsObject();
        const id = String(row.id ?? '');
        const mid = String(row.mid ?? '');
        const flds = String(row.flds ?? '').split(FIELD_SEPARATOR);
        const tags = String(row.tags ?? '')
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        if (id) {
          notesById.set(id, { mid, fields: flds, tags });
        }
      }
    } finally {
      noteStmt.free();
    }

    // 3. Read existing revlog entries if present
    const revlogsByAnkiCid = new Map<
      string,
      Array<{
        rating: FsrsRatingValue;
        reviewTime: number;
        elapsedDays: number;
        scheduledDays: number;
        state: FsrsStateValue;
      }>
    >();

    const nowMs = Date.now();
    const maxValidRevlogMs = nowMs + 86400000 * 365;

    if (tableExists(sqlite, 'revlog')) {
      try {
        const rawRevRows: Array<{
          cid: string;
          reviewTime: number;
          ease: number;
          ivl: number;
          ankiType: number;
        }> = [];
        const revStmt = sqlite.prepare('SELECT id, cid, ease, ivl, type FROM revlog');
        try {
          while (revStmt.step()) {
            const row = revStmt.getAsObject();
            const cid = String(row.cid ?? '');
            const reviewTime = Number(row.id ?? 0);
            const ease = Number(row.ease ?? 0);
            const ivl = Number(row.ivl ?? 0);
            const ankiType = Number(row.type ?? 0);

            if (
              !cid ||
              !Number.isFinite(reviewTime) ||
              reviewTime < MIN_VALID_REVLOG_MS ||
              reviewTime > maxValidRevlogMs
            ) {
              continue;
            }
            if (ease < 1 || ease > 4) continue;
            rawRevRows.push({ cid, reviewTime, ease, ivl, ankiType });
          }
        } finally {
          revStmt.free();
        }

        rawRevRows.sort((a, b) => a.reviewTime - b.reviewTime);
        for (const r of rawRevRows) {
          const rating = r.ease as FsrsRatingValue;
          const scheduledDays = Number.isFinite(r.ivl) && r.ivl > 0 ? r.ivl : 0;
          const state = mapAnkiRevlogTypeToState(r.ankiType);

          const bucket = revlogsByAnkiCid.get(r.cid);
          const prev = bucket && bucket.length > 0 ? bucket[bucket.length - 1] : null;
          const elapsedDays = prev
            ? Math.max(0, Math.round(((r.reviewTime - prev.reviewTime) / 86400000) * 100) / 100)
            : 0;

          const item = { rating, reviewTime: r.reviewTime, elapsedDays, scheduledDays, state };
          if (bucket) {
            bucket.push(item);
          } else {
            revlogsByAnkiCid.set(r.cid, [item]);
          }
        }
      } catch (err) {
        console.warn('[Lexicon] Skipping unreadable revlog entries during import.', err);
      }
    }

    // 4. Read cards and group into decks
    const importBatchId = `apkg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const deckIdMap = new Map<string, DeckRecord>();
    const cardsToInsert: CardRecord[] = [];
    const revlogsToInsert: Omit<RevlogRecord, 'id'>[] = [];
    const referencedMediaByDeck = new Map<string, Set<string>>();

    const seenCardIds = new Set<string>();
    const cardStmt = sqlite.prepare('SELECT id, nid, did, ord FROM cards');
    try {
      while (cardStmt.step()) {
        const row = cardStmt.getAsObject();
        const ankiCid = String(row.id ?? '');
        if (!ankiCid || seenCardIds.has(ankiCid)) continue;
        seenCardIds.add(ankiCid);
        const nid = String(row.nid ?? '');
        const did = String(row.did ?? '1');
        const ord = Number(row.ord ?? 0);

        const note = notesById.get(nid);
        if (!note) continue;

        let deckRec = deckIdMap.get(did);
        if (!deckRec) {
          const deckName = decksMap.get(did) ?? fallbackDeckName;
          const localDeckId = `${importBatchId}-d-${did}`;
          deckRec = {
            id: localDeckId,
            name: deckName === 'Default' && decksMap.size <= 1 ? fallbackDeckName : deckName,
            description: `Imported from ${file.name} (${formatDetected})`,
            source: 'apkg',
            createdAt: nowMs,
            lastStudiedAt: null,
          };
          deckIdMap.set(did, deckRec);
          referencedMediaByDeck.set(localDeckId, new Set<string>());
        }

        const model = modelsMap.get(note.mid);
        const fieldMap = new Map<string, string>();
        const fieldEntries: NoteFieldEntry[] = note.fields.map((rawValue, idx) => {
          const name = model?.fieldNames[idx] ?? `Field ${idx + 1}`;
          if (model?.fieldNames[idx]) {
            fieldMap.set(model.fieldNames[idx], rawValue);
          }
          return { name, rawValue };
        });

        const template = model?.templates[ord] ?? model?.templates[0];
        let rawFront = '';
        let rawBack = '';
        let typeInFieldName: string | null = null;

        if (template && template.qfmt) {
          const frontRes = renderMustacheTemplate(template.qfmt, fieldMap);
          rawFront = frontRes.rendered;
          typeInFieldName = frontRes.typeInFieldName;

          const backRes = renderMustacheTemplate(template.afmt, fieldMap, rawFront);
          rawBack = backRes.rendered;
          if (!typeInFieldName && backRes.typeInFieldName) {
            typeInFieldName = backRes.typeInFieldName;
          }
        }

        // Fallback if templates were empty or unresolved
        if (!rawFront) {
          rawFront = note.fields[0] ?? '';
        }
        if (!rawBack) {
          rawBack = note.fields.slice(1).filter(Boolean).join('<hr />') || note.fields[0] || '';
        }

        // Detect cloze syntax across front/primary field
        const clozeSourceCandidate = note.fields.find((f) => /\{\{c\d+::/.test(f)) ?? rawFront;
        const clozeIndices = extractClozeIndices(clozeSourceCandidate);
        const isClozeCard = Boolean((model?.isCloze || clozeIndices.length > 0) && clozeIndices.length > 0);
        const targetClozeIndex = isClozeCard
          ? clozeIndices.includes(ord + 1)
            ? ord + 1
            : clozeIndices[0]
          : undefined;

        let cardType: CardType = 'basic';
        let expectedAnswer: string | undefined;
        let vocabData: CardRecord['vocab'];
        let audioRefs: string[] = [];
        let imageRefs: string[] = [];
        let sanitizedFront = '';
        let sanitizedBack = '';
        let plainPromptText = '';

        if (isClozeCard) {
          cardType = 'cloze';
        } else if (typeInFieldName) {
          cardType = 'type-in';
          expectedAnswer = htmlToPlainText(fieldMap.get(typeInFieldName) ?? rawBack);
        } else if (shouldMapAsVocabularyNote(fieldEntries)) {
          const mapped = mapVocabularyFields(fieldEntries);
          if (mapped) {
            cardType = 'vocab';
            vocabData = mapped.vocab;
            audioRefs = mapped.orderedAudioRefs;
            imageRefs = mapped.allImageRefs;
            sanitizedFront = mapped.vocab.wordHtml;
            sanitizedBack = [
              ...mapped.vocab.translations.map((t) => t.html),
              ...mapped.vocab.examples.map((ex) => ex.html),
              ...mapped.vocab.extraFields.map((extra) => extra.html),
            ]
              .filter(Boolean)
              .join('<hr />');
            plainPromptText = mapped.vocab.wordPlain;
          }
        }

        if (cardType !== 'vocab') {
          const combinedRaw = [rawFront, rawBack, clozeSourceCandidate, ...note.fields].join(' ');
          audioRefs = extractSoundRefs(combinedRaw);
          imageRefs = extractImageRefs(combinedRaw);
          sanitizedFront = sanitizeCardHtml(rawFront);
          sanitizedBack = sanitizeCardHtml(rawBack);
          plainPromptText = htmlToPlainText(isClozeCard ? clozeSourceCandidate : rawFront);
        }

        const mediaRefs = Array.from(new Set([...audioRefs, ...imageRefs]));

        const deckMediaSet = referencedMediaByDeck.get(deckRec.id);
        if (deckMediaSet) {
          for (const ref of mediaRefs) {
            deckMediaSet.add(ref);
          }
        }

        const localCardId = `${deckRec.id}-c-${ankiCid}`;
        const cardHistory = revlogsByAnkiCid.get(ankiCid) ?? [];
        let fsrsFields = createInitialFsrsFields(nowMs + cardsToInsert.length);
        if (cardHistory.length > 0) {
          try {
            const replayed = replayHistoryIntoFsrsCard(
              cardHistory.map((h) => ({ rating: h.rating, reviewTime: h.reviewTime })),
              nowMs,
            );
            if (
              Number.isFinite(replayed.due) &&
              Number.isFinite(replayed.stability) &&
              Number.isFinite(replayed.difficulty)
            ) {
              fsrsFields = replayed;
            }
          } catch {
            // Keep default initial FSRS fields if historical replay encounters invalid dates
          }
        }

        if (cardHistory.length > 0) {
          const latestReview = cardHistory[cardHistory.length - 1].reviewTime;
          if (!deckRec.lastStudiedAt || latestReview > deckRec.lastStudiedAt) {
            deckRec.lastStudiedAt = latestReview;
          }
          for (const h of cardHistory) {
            revlogsToInsert.push({
              cardId: localCardId,
              deckId: deckRec.id,
              rating: h.rating,
              reviewTime: h.reviewTime,
              elapsedDays: h.elapsedDays,
              scheduledDays: h.scheduledDays,
              state: h.state,
              source: 'apkg',
            });
          }
        }

        cardsToInsert.push({
          id: localCardId,
          deckId: deckRec.id,
          noteId: `${deckRec.id}-n-${nid}`,
          cardType,
          frontHtml: sanitizedFront,
          backHtml: sanitizedBack,
          plainPromptText,
          clozeText: isClozeCard ? clozeSourceCandidate : undefined,
          clozeIndex: targetClozeIndex,
          expectedAnswer,
          vocab: vocabData,
          tags: note.tags,
          audioRefs,
          mediaRefs,
          ...fsrsFields,
        });
      }
    } finally {
      cardStmt.free();
    }

    if (cardsToInsert.length === 0) {
      throw new Error('No readable cards were found inside this .apkg package.');
    }

    // 5. Extract referenced media blobs from ZIP and decompress zstd media if needed
    report('media', 'Extracting embedded images and audio files...', 74);
    const decksList = Array.from(deckIdMap.values());
    const mediaRecordsByKey = new Map<string, MediaRecord>();
    const filenameToZipKey = new Map<string, string>();
    const lowerFilenameToZipKey = new Map<string, string>();
    for (const [zipKey, rawName] of Object.entries(mediaManifest)) {
      const normalized = normalizeMediaFilename(rawName);
      if (normalized) {
        if (!filenameToZipKey.has(normalized)) {
          filenameToZipKey.set(normalized, zipKey);
        }
        const lower = normalized.toLowerCase();
        if (!lowerFilenameToZipKey.has(lower)) {
          lowerFilenameToZipKey.set(lower, zipKey);
        }
      }
    }

    for (const deck of decksList) {
      const refs = referencedMediaByDeck.get(deck.id) ?? new Set<string>();
      for (const filename of refs) {
        const zipKey =
          filenameToZipKey.get(filename) ?? lowerFilenameToZipKey.get(filename.toLowerCase());
        if (!zipKey) continue;
        const zipFile = findMediaZipEntry(zip, zipKey, dbDirPrefix);
        if (!zipFile) continue;

        try {
          const rawMediaBytes = await zipFile.async('uint8array');
          let finalBytes: Uint8Array;
          try {
            finalBytes = maybeDecompressZstd(rawMediaBytes);
          } catch {
            finalBytes = rawMediaBytes;
          }
          const mimeType = guessMimeType(filename);
          const blobBytes = new Uint8Array(finalBytes.byteLength);
          blobBytes.set(finalBytes);
          const blob = new Blob([blobBytes], { type: mimeType });
          const recordKey = `${deck.id}:${filename}`;

          mediaRecordsByKey.set(recordKey, {
            key: recordKey,
            deckId: deck.id,
            filename,
            mimeType,
            blob,
          });
        } catch (err) {
          console.warn(`[Lexicon] Skipping unreadable media file "${filename}".`, err);
        }
      }
    }

    const mediaRecords = Array.from(mediaRecordsByKey.values());

    // 6. Persist everything to IndexedDB in safe batches
    report('saving', 'Writing decks, cards, media, and review log locally...', 88);
    try {
      await db.transaction('rw', db.decks, db.cards, db.revlog, async () => {
        await db.decks.bulkPut(decksList);
        const CARD_CHUNK = 500;
        for (let i = 0; i < cardsToInsert.length; i += CARD_CHUNK) {
          await db.cards.bulkPut(cardsToInsert.slice(i, i + CARD_CHUNK));
        }
        const REVLOG_CHUNK = 1000;
        for (let i = 0; i < revlogsToInsert.length; i += REVLOG_CHUNK) {
          await db.revlog.bulkAdd(revlogsToInsert.slice(i, i + REVLOG_CHUNK));
        }
      });

      if (mediaRecords.length > 0) {
        const MEDIA_CHUNK = 100;
        for (let i = 0; i < mediaRecords.length; i += MEDIA_CHUNK) {
          await db.media.bulkPut(mediaRecords.slice(i, i + MEDIA_CHUNK));
          const pct = Math.min(99, 90 + Math.round(((i + MEDIA_CHUNK) / mediaRecords.length) * 9));
          report('saving', 'Saving embedded media locally...', pct);
        }
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const detail = err instanceof Error ? err.message : String(err);
      if (name === 'QuotaExceededError' || detail.toLowerCase().includes('quota')) {
        throw new Error(
          'Browser storage quota exceeded while saving this deck. Delete unused decks or import a smaller package.',
        );
      }
      throw new Error(`Failed to save imported deck to browser storage (${detail}).`);
    }

    const primaryDeck = decksList[0];
    report('complete', 'Import finished and ready to study.', 100);

    return {
      decksImported: decksList.length,
      primaryDeckId: primaryDeck.id,
      primaryDeckName: primaryDeck.name,
      cardsImported: cardsToInsert.length,
      mediaStored: mediaRecords.length,
      revlogsImported: revlogsToInsert.length,
      formatDetected,
    };
  } finally {
    sqlite.close();
  }
}
