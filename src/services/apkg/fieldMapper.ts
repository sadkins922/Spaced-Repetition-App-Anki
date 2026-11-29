import type { VocabCardData, VocabLabeledField } from '../../types/study';
import {
  extractImageRefs,
  extractSoundRefs,
  htmlToPlainText,
  sanitizeCardHtml,
  stripSoundTokens,
} from '../../utils/cardRender';

export interface NoteFieldEntry {
  name: string;
  rawValue: string;
}

export interface VocabMappingResult {
  vocab: VocabCardData;
  orderedAudioRefs: string[];
  allImageRefs: string[];
}

const HEADWORD_PRIORITY_PATTERNS = [
  /^(headword|word|term|expression|vocabulary|vocab|lemma|target\s*word|english\s*word)$/i,
  /\b(headword|word|term|expression|vocabulary|vocab|lemma)\b/i,
  /^front$/i,
];

const POS_PATTERN = /^(pos|part[\s_-]*of[\s_-]*speech|grammar|type|word[\s_-]*class|category)$/i;
const POS_SUBSTRING_PATTERN = /(part[\s_-]*of[\s_-]*speech|\bpos\b)/i;

const AUDIO_FIELD_PATTERN = /(pronunciation|audio|sound|tts|voice|recording|speak|ipa|phonetic)/i;

const EXAMPLE_FIELD_PATTERN = /(example|sentence|context|usage|sample)/i;

const INDEX_FIELD_NAME_PATTERN = /^(#|id|index|no\.?|num|number|order|seq|sort)$/i;

const MEANING_FIELD_PATTERN =
  /(meaning|definition|\bdef\b|translation|trans|back|gloss|sense|explanation|native|mother[\s_-]*tongue|\bl1\b)/i;

const LANGUAGE_FIELD_PATTERN =
  /\b(turkish|spanish|arabic|english|french|german|italian|portuguese|russian|chinese|mandarin|cantonese|japanese|korean|hindi|urdu|persian|farsi|dutch|polish|swedish|norwegian|danish|finnish|greek|hebrew|vietnamese|thai|indonesian|malay|tagalog|filipino|ukrainian|czech|romanian|hungarian|bulgarian|croatian|serbian|slovak|slovenian|swahili|bengali|tamil|telugu|marathi|gujarati|punjabi|catalan|kurdish|azerbaijani|uzbek|kazakh|georgian|armenian|albanian|lithuanian|latvian|estonian|icelandic|tr|es|ar|en|fr|de|it|pt|ru|zh|ja|ko|hi|fa|nl|pl|vi|th|id|uk)\b/i;

function isNumericOnlyText(plain: string): boolean {
  const trimmed = plain.trim();
  if (!trimmed) return false;
  return /^#?\d+([.,/-]\d+)*$/.test(trimmed);
}

function hasVisibleContent(rawValue: string): boolean {
  const withoutSounds = stripSoundTokens(rawValue);
  if (htmlToPlainText(withoutSounds).length > 0) {
    return true;
  }
  return extractImageRefs(withoutSounds).length > 0;
}

function isSimpleTwoFieldBasic(entries: NoteFieldEntry[]): boolean {
  if (entries.length > 2) {
    return false;
  }
  if (entries.length <= 1) {
    return true;
  }
  const names = entries.map((e) => e.name.trim().toLowerCase());
  const isStandardFrontBack =
    (names[0] === 'front' && names[1] === 'back') ||
    (names[0] === 'question' && names[1] === 'answer') ||
    (names[0] === '' && names[1] === '');
  return isStandardFrontBack;
}

/**
 * Determines whether an Anki note should be imported as a structured multi-field
 * vocabulary card rather than a standard 2-field Front/Back basic card.
 */
export function shouldMapAsVocabularyNote(entries: NoteFieldEntry[]): boolean {
  if (entries.length === 0 || isSimpleTwoFieldBasic(entries)) {
    return false;
  }

  // Multi-field notes (3+ fields) or explicitly structured vocabulary field names
  if (entries.length >= 3) {
    return true;
  }

  // For 2-field notes with explicit vocab/language naming (e.g., Word + Turkish / Meaning)
  const hasExplicitVocabSignal = entries.some(
    (e) =>
      HEADWORD_PRIORITY_PATTERNS[0].test(e.name.trim()) ||
      POS_PATTERN.test(e.name.trim()) ||
      EXAMPLE_FIELD_PATTERN.test(e.name) ||
      LANGUAGE_FIELD_PATTERN.test(e.name),
  );
  return hasExplicitVocabSignal;
}

export function mapVocabularyFields(entries: NoteFieldEntry[]): VocabMappingResult | null {
  if (entries.length === 0) {
    return null;
  }

  const prioritizedAudio: string[] = [];
  const secondaryAudio: string[] = [];
  const allImageRefs: string[] = [];

  for (const entry of entries) {
    const sounds = extractSoundRefs(entry.rawValue);
    const targetAudioBucket = AUDIO_FIELD_PATTERN.test(entry.name)
      ? prioritizedAudio
      : secondaryAudio;
    for (const s of sounds) {
      if (!targetAudioBucket.includes(s)) {
        targetAudioBucket.push(s);
      }
    }

    const imgs = extractImageRefs(entry.rawValue);
    for (const img of imgs) {
      if (!allImageRefs.includes(img)) {
        allImageRefs.push(img);
      }
    }
  }

  const orderedAudioRefs = Array.from(new Set([...prioritizedAudio, ...secondaryAudio]));
  const consumed = new Set<number>();

  // 1. Identify Headword / Target Term
  let headwordIdx = -1;
  for (const pattern of HEADWORD_PRIORITY_PATTERNS) {
    const found = entries.findIndex((entry, idx) => {
      if (consumed.has(idx)) return false;
      if (!pattern.test(entry.name.trim())) return false;
      const plain = htmlToPlainText(stripSoundTokens(entry.rawValue));
      return plain.length > 0 && !isNumericOnlyText(plain);
    });
    if (found !== -1) {
      headwordIdx = found;
      break;
    }
  }

  // Fallback: first non-numeric, non-audio-only text field (skipping leading ID/index fields like "1")
  if (headwordIdx === -1) {
    headwordIdx = entries.findIndex((entry) => {
      if (INDEX_FIELD_NAME_PATTERN.test(entry.name.trim())) return false;
      if (AUDIO_FIELD_PATTERN.test(entry.name) && !hasVisibleContent(entry.rawValue)) {
        return false;
      }
      const plain = htmlToPlainText(stripSoundTokens(entry.rawValue));
      return plain.length > 0 && !isNumericOnlyText(plain);
    });
  }

  if (headwordIdx === -1) {
    return null;
  }

  consumed.add(headwordIdx);
  const headwordEntry = entries[headwordIdx];
  const wordHtml = sanitizeCardHtml(headwordEntry.rawValue);
  const wordPlain = htmlToPlainText(stripSoundTokens(headwordEntry.rawValue));

  // 2. Identify Part of Speech (optional)
  let pos: string | undefined;
  const posIdx = entries.findIndex((entry, idx) => {
    if (consumed.has(idx)) return false;
    const name = entry.name.trim();
    if (!POS_PATTERN.test(name) && !POS_SUBSTRING_PATTERN.test(name)) return false;
    return htmlToPlainText(stripSoundTokens(entry.rawValue)).length > 0;
  });
  if (posIdx !== -1) {
    consumed.add(posIdx);
    pos = htmlToPlainText(stripSoundTokens(entries[posIdx].rawValue));
  }

  // 3. Identify Pronunciation / Audio fields (consume audio-only fields; retain visible phonetic/IPA text if present)
  const phoneticParts: string[] = [];
  entries.forEach((entry, idx) => {
    if (consumed.has(idx)) return;
    if (!AUDIO_FIELD_PATTERN.test(entry.name)) return;
    consumed.add(idx);
    const visibleText = htmlToPlainText(stripSoundTokens(entry.rawValue));
    if (visibleText) {
      phoneticParts.push(visibleText);
    }
  });
  const phonetic = phoneticParts.length > 0 ? phoneticParts.join(' · ') : undefined;

  // 4. Collect Example Sentence(s)
  const examples: VocabLabeledField[] = [];
  entries.forEach((entry, idx) => {
    if (consumed.has(idx)) return;
    if (!EXAMPLE_FIELD_PATTERN.test(entry.name)) return;
    consumed.add(idx);
    if (!hasVisibleContent(entry.rawValue)) return;
    const html = sanitizeCardHtml(entry.rawValue);
    if (html.trim()) {
      examples.push({
        label: entry.name.trim() || 'Example',
        html,
      });
    }
  });

  // 5. Collect Translation / Meaning / Language-named fields
  const translations: VocabLabeledField[] = [];
  entries.forEach((entry, idx) => {
    if (consumed.has(idx)) return;
    const name = entry.name.trim();
    if (!MEANING_FIELD_PATTERN.test(name) && !LANGUAGE_FIELD_PATTERN.test(name)) {
      return;
    }
    consumed.add(idx);
    if (!hasVisibleContent(entry.rawValue)) return;
    const html = sanitizeCardHtml(entry.rawValue);
    if (html.trim()) {
      translations.push({
        label: name || 'Meaning',
        html,
      });
    }
  });

  // 6. Preserve all remaining non-empty fields as structured { label, html } metadata pairs
  const extraFields: VocabLabeledField[] = [];
  entries.forEach((entry, idx) => {
    if (consumed.has(idx)) return;
    if (!hasVisibleContent(entry.rawValue)) return;
    const html = sanitizeCardHtml(entry.rawValue);
    if (html.trim()) {
      extraFields.push({
        label: entry.name.trim() || `Field ${idx + 1}`,
        html,
      });
    }
  });

  // If no explicit translation field matched by name, promote the first non-numeric extra field so the back still has a primary meaning
  if (translations.length === 0 && extraFields.length > 0) {
    const candidateIdx = extraFields.findIndex(
      (f) => !isNumericOnlyText(htmlToPlainText(f.html)) && !INDEX_FIELD_NAME_PATTERN.test(f.label),
    );
    if (candidateIdx !== -1) {
      const [promoted] = extraFields.splice(candidateIdx, 1);
      translations.push(promoted);
    }
  }

  return {
    vocab: {
      wordHtml,
      wordPlain,
      pos,
      phonetic,
      translations,
      examples,
      extraFields,
    },
    orderedAudioRefs,
    allImageRefs,
  };
}
