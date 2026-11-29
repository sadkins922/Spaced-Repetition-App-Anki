import DOMPurify from 'dompurify';

const SOUND_REGEX = /\[sound:([^\]]+)\]/gi;
const CLOZE_REGEX = /\{\{c(\d+)::([^}]+?)(?:::([^}]+?))?\}\}/g;

const ALLOWED_TAGS = [
  'a',
  'b',
  'blockquote',
  'br',
  'code',
  'div',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'hr',
  'i',
  'img',
  'li',
  'ol',
  'p',
  'pre',
  'ruby',
  'rt',
  'rp',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
];

const ALLOWED_ATTR = ['alt', 'class', 'colspan', 'data-media-ref', 'rowspan', 'src', 'title'];

export function normalizeMediaFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^(\.\/|\/)+/, '')
    .replace(/\\/g, '/');
  // Prevent directory traversal by stripping any parent path segments
  const segments = cleaned
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
  return segments.join('/');
}

export function extractSoundRefs(html: string): string[] {
  const refs: string[] = [];
  let match: RegExpExecArray | null;
  const regex = new RegExp(SOUND_REGEX.source, 'gi');
  while ((match = regex.exec(html)) !== null) {
    const normalized = normalizeMediaFilename(match[1]);
    if (normalized && !refs.includes(normalized)) {
      refs.push(normalized);
    }
  }
  return refs;
}

export function stripSoundTokens(html: string): string {
  return html.replace(SOUND_REGEX, '').trim();
}

export function extractImageRefs(html: string): string[] {
  const refs: string[] = [];
  if (typeof DOMParser === 'undefined') {
    return refs;
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const imgs = doc.querySelectorAll('img');
  imgs.forEach((img) => {
    const rawSrc = img.getAttribute('src') ?? '';
    if (!rawSrc || /^(https?:|data:|blob:|javascript:)/i.test(rawSrc.trim())) {
      return;
    }
    const normalized = normalizeMediaFilename(decodeSafeUri(rawSrc));
    if (normalized && !refs.includes(normalized)) {
      refs.push(normalized);
    }
  });
  return refs;
}

function decodeSafeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function sanitizeCardHtml(rawHtml: string): string {
  const withoutSound = stripSoundTokens(rawHtml);

  // Use DOMPurify with strict allowlist; block scripts, event handlers, iframes, and unsafe schemes
  const clean = DOMPurify.sanitize(withoutSound, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'svg', 'math'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'style'],
    ALLOWED_URI_REGEXP: /^(?:blob:|https?:|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  });

  if (typeof DOMParser === 'undefined') {
    return clean;
  }

  // Rewrite relative image src references to data-media-ref so the renderer resolves them safely via IndexedDB blob URLs
  const doc = new DOMParser().parseFromString(clean, 'text/html');
  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    if (!src) {
      img.remove();
      return;
    }
    if (/^(javascript:|data:|vbscript:)/i.test(src)) {
      img.remove();
      return;
    }
    if (/^https?:/i.test(src)) {
      // Remove external hotlinks to maintain strict offline client-only privacy
      img.remove();
      return;
    }
    if (!/^blob:/i.test(src)) {
      const normalized = normalizeMediaFilename(decodeSafeUri(src));
      if (normalized) {
        img.setAttribute('data-media-ref', normalized);
        img.removeAttribute('src');
        if (!img.getAttribute('alt')) {
          img.setAttribute('alt', normalized);
        }
      } else {
        img.remove();
      }
    }
  });

  // Remove any anchor href with unsafe schemes
  doc.querySelectorAll('a').forEach((anchor) => {
    anchor.removeAttribute('href');
  });

  return doc.body.innerHTML;
}

export function bindMediaUrlsToHtml(
  sanitizedHtml: string,
  mediaUrlMap: ReadonlyMap<string, string>,
): string {
  if (typeof DOMParser === 'undefined' || mediaUrlMap.size === 0) {
    return sanitizedHtml;
  }
  const doc = new DOMParser().parseFromString(sanitizedHtml, 'text/html');
  doc.querySelectorAll('img[data-media-ref]').forEach((img) => {
    const ref = img.getAttribute('data-media-ref');
    if (!ref) return;
    const blobUrl = mediaUrlMap.get(ref);
    if (blobUrl) {
      img.setAttribute('src', blobUrl);
      img.setAttribute('referrerpolicy', 'no-referrer');
    } else {
      img.remove();
    }
  });
  return doc.body.innerHTML;
}

export function htmlToPlainText(html: string): string {
  const withoutClozeSyntax = html.replace(CLOZE_REGEX, '$2');
  const withoutSounds = stripSoundTokens(withoutClozeSyntax);
  if (typeof DOMParser === 'undefined') {
    return withoutSounds.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const doc = new DOMParser().parseFromString(withoutSounds, 'text/html');
  return (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function extractClozeIndices(text: string): number[] {
  const indices = new Set<number>();
  const regex = new RegExp(CLOZE_REGEX.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const idx = Number.parseInt(match[1], 10);
    if (Number.isFinite(idx) && idx > 0) {
      indices.add(idx);
    }
  }
  return Array.from(indices).sort((a, b) => a - b);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderClozeHtml(
  templateHtml: string,
  targetIndex: number,
  revealed: boolean,
): string {
  const replaced = templateHtml.replace(
    new RegExp(CLOZE_REGEX.source, 'g'),
    (_full, rawIndex: string, answer: string, hint?: string) => {
      const idx = Number.parseInt(rawIndex, 10);
      if (idx !== targetIndex) {
        return answer;
      }
      if (revealed) {
        return `<span class="cloze-answer">${escapeHtml(answer)}</span>`;
      }
      const label = hint && hint.trim().length > 0 ? `[${escapeHtml(hint.trim())}]` : '[ ... ]';
      return `<span class="cloze-blank">${label}</span>`;
    },
  );
  return sanitizeCardHtml(replaced);
}

export interface DiffSegment {
  text: string;
  status: 'match' | 'missing' | 'extra';
}

export interface TypeAnswerComparison {
  isExactMatch: boolean;
  expectedSegments: DiffSegment[];
  typedSegments: DiffSegment[];
}

export function compareTypedAnswer(expectedRaw: string, typedRaw: string): TypeAnswerComparison {
  const expected = expectedRaw.trim();
  const typed = typedRaw.trim();
  const isExactMatch = expected.toLowerCase() === typed.toLowerCase();

  if (isExactMatch) {
    return {
      isExactMatch: true,
      expectedSegments: [{ text: expected, status: 'match' }],
      typedSegments: [{ text: typed || expected, status: 'match' }],
    };
  }

  // Compute character-level LCS diff (case-insensitive matching, original casing preserved)
  const a = Array.from(expected);
  const b = Array.from(typed);
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i].toLowerCase() === b[j].toLowerCase()) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const expectedSegments: DiffSegment[] = [];
  const typedSegments: DiffSegment[] = [];

  const pushSeg = (arr: DiffSegment[], char: string, status: DiffSegment['status']) => {
    const prev = arr[arr.length - 1];
    if (prev && prev.status === status) {
      prev.text += char;
    } else {
      arr.push({ text: char, status });
    }
  };

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i].toLowerCase() === b[j].toLowerCase()) {
      pushSeg(expectedSegments, a[i], 'match');
      pushSeg(typedSegments, b[j], 'match');
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      pushSeg(expectedSegments, a[i], 'missing');
      i++;
    } else {
      pushSeg(typedSegments, b[j], 'extra');
      j++;
    }
  }
  while (i < m) {
    pushSeg(expectedSegments, a[i], 'missing');
    i++;
  }
  while (j < n) {
    pushSeg(typedSegments, b[j], 'extra');
    j++;
  }

  return {
    isExactMatch: false,
    expectedSegments,
    typedSegments,
  };
}
