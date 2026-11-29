import { decompress as zstdDecompress } from 'fzstd';
import { normalizeMediaFilename } from '../../utils/cardRender';

// Zstandard frame magic bytes: 0xFD2FB528 in little-endian => 28 B5 2F FD
export function isZstdCompressed(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
  );
}

export function maybeDecompressZstd(bytes: Uint8Array): Uint8Array {
  if (!isZstdCompressed(bytes)) {
    return bytes;
  }
  return zstdDecompress(bytes);
}

class ProtobufReader {
  private pos = 0;
  private readonly view: Uint8Array;
  private readonly end: number;

  constructor(bytes: Uint8Array, start = 0, end = bytes.length) {
    this.view = bytes;
    this.pos = start;
    this.end = end;
  }

  hasMore(): boolean {
    return this.pos < this.end;
  }

  readVarint(): number {
    let result = 0;
    let shift = 0;
    while (this.pos < this.end) {
      const byte = this.view[this.pos++];
      // Avoid 32-bit bitwise overflow for larger varints using arithmetic for high bits
      if (shift < 28) {
        result |= (byte & 0x7f) << shift;
      } else {
        result += (byte & 0x7f) * Math.pow(2, shift);
      }
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7;
      if (shift > 63) {
        throw new Error('Malformed Protobuf varint in Anki media manifest.');
      }
    }
    throw new Error('Unexpected end of Protobuf varint.');
  }

  readLengthDelimited(): Uint8Array {
    const len = this.readVarint();
    if (len < 0 || this.pos + len > this.end) {
      throw new Error('Protobuf length-delimited field exceeds buffer bounds.');
    }
    const slice = this.view.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  skipField(wireType: number): void {
    switch (wireType) {
      case 0: // varint
        this.readVarint();
        break;
      case 1: // 64-bit
        this.pos = Math.min(this.end, this.pos + 8);
        break;
      case 2: { // length-delimited
        const len = this.readVarint();
        this.pos = Math.min(this.end, this.pos + Math.max(0, len));
        break;
      }
      case 5: // 32-bit
        this.pos = Math.min(this.end, this.pos + 4);
        break;
      default:
        // Unsupported/deprecated group wire type: stop safely
        this.pos = this.end;
        break;
    }
  }
}

const utf8Decoder = new TextDecoder('utf-8');

/**
 * Decodes Anki's modern Protobuf MediaEntries message:
 * message MediaEntries { repeated MediaEntry entries = 1; }
 * message MediaEntry   { string name = 1; uint32 size = 2; bytes sha1 = 3; }
 *
 * Returns a map of zip entry index ("0", "1", "2", ...) -> normalized UTF-8 filename.
 */
export function decodeProtobufMediaManifest(rawBytes: Uint8Array): Record<string, string> {
  const bytes = maybeDecompressZstd(rawBytes);
  const reader = new ProtobufReader(bytes);
  const manifest: Record<string, string> = {};
  let index = 0;

  try {
    while (reader.hasMore()) {
      const tag = reader.readVarint();
      if (tag === 0) break;
      const fieldNumber = tag >>> 3;
      const wireType = tag & 0x07;

      if (fieldNumber === 1 && wireType === 2) {
        const entryBytes = reader.readLengthDelimited();
        const entryReader = new ProtobufReader(entryBytes);
        let filename = '';

        try {
          while (entryReader.hasMore()) {
            const entryTag = entryReader.readVarint();
            if (entryTag === 0) break;
            const entryField = entryTag >>> 3;
            const entryWire = entryTag & 0x07;

            if (entryField === 1 && entryWire === 2) {
              const nameBytes = entryReader.readLengthDelimited();
              filename = utf8Decoder.decode(nameBytes);
            } else {
              entryReader.skipField(entryWire);
            }
          }
        } catch {
          // Keep any filename decoded before malformed trailing bytes
        }

        const normalized = normalizeMediaFilename(filename);
        if (normalized) {
          manifest[String(index)] = normalized;
        }
        index += 1;
      } else {
        reader.skipField(wireType);
      }
    }
  } catch {
    // Return entries decoded prior to any malformed trailing bytes
  }

  return manifest;
}

/**
 * Decodes either a legacy JSON `media` manifest or a modern zstd-compressed
 * Protobuf `media` manifest from an .apkg archive.
 */
export function decodeAnkiMediaManifest(rawBytes: Uint8Array): Record<string, string> {
  if (rawBytes.length === 0) {
    return {};
  }

  let decompressed: Uint8Array;
  try {
    decompressed = maybeDecompressZstd(rawBytes);
  } catch {
    decompressed = rawBytes;
  }

  if (decompressed.length === 0) {
    return {};
  }

  // Skip optional UTF-8 BOM (EF BB BF) and leading ASCII whitespace
  let startOffset = 0;
  if (
    decompressed.length >= 3 &&
    decompressed[0] === 0xef &&
    decompressed[1] === 0xbb &&
    decompressed[2] === 0xbf
  ) {
    startOffset = 3;
  }

  let firstNonWs = startOffset;
  while (
    firstNonWs < decompressed.length &&
    (decompressed[firstNonWs] === 0x20 ||
      decompressed[firstNonWs] === 0x0a ||
      decompressed[firstNonWs] === 0x0d ||
      decompressed[firstNonWs] === 0x09)
  ) {
    firstNonWs++;
  }

  // Check if content is legacy UTF-8 JSON object (`{ "0": "image.png", ... }`)
  if (firstNonWs < decompressed.length && decompressed[firstNonWs] === 0x7b /* '{' */) {
    try {
      const jsonText = utf8Decoder.decode(decompressed.subarray(startOffset));
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const manifest: Record<string, string> = {};
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === 'string') {
            const normalized = normalizeMediaFilename(value);
            if (normalized) {
              manifest[key] = normalized;
            }
          }
        }
      }
      return manifest;
    } catch {
      // Fall through to Protobuf decoder
    }
  }

  return decodeProtobufMediaManifest(decompressed);
}

/**
 * Extracts readable UTF-8 strings from Protobuf blobs used in Anki Schema 18+
 * `templates.config` / `fields` columns when needed.
 */
export function extractProtobufTemplateStrings(rawBytes: Uint8Array): string[] {
  const results: string[] = [];
  try {
    const reader = new ProtobufReader(rawBytes);
    while (reader.hasMore()) {
      const tag = reader.readVarint();
      const fieldNumber = tag >>> 3;
      const wireType = tag & 0x07;
      if ((fieldNumber === 1 || fieldNumber === 2) && wireType === 2) {
        const strBytes = reader.readLengthDelimited();
        results[fieldNumber - 1] = utf8Decoder.decode(strBytes);
      } else {
        reader.skipField(wireType);
      }
    }
  } catch {
    // Return any partial strings extracted safely
  }
  return results;
}
