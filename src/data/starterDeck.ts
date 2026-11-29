import { createInitialFsrsFields } from '../services/fsrsService';
import type { CardRecord, DeckRecord } from '../types/study';
import { htmlToPlainText, sanitizeCardHtml } from '../utils/cardRender';

export const STARTER_DECK_ID = 'starter-english-precision';

export function buildStarterDeckData(): { deck: DeckRecord; cards: CardRecord[] } {
  const now = Date.now();
  const deck: DeckRecord = {
    id: STARTER_DECK_ID,
    name: 'English Precision Vocabulary',
    description:
      'Eight curated cards covering nuanced vocabulary, cloze collocations, and spelling recall.',
    source: 'starter',
    createdAt: now,
    lastStudiedAt: null,
  };

  const rawCards: Array<{
    id: string;
    cardType: CardRecord['cardType'];
    frontHtml: string;
    backHtml: string;
    plainPromptText: string;
    clozeText?: string;
    clozeIndex?: number;
    expectedAnswer?: string;
    tags: string[];
  }> = [
    {
      id: 'starter-card-1',
      cardType: 'basic',
      frontHtml: `
        <p><strong>Pragmatic</strong></p>
        <p>/præɡˈmæt.ɪk/ · adjective</p>
        <p>Define this word and recall a natural workplace usage.</p>
      `,
      backHtml: `
        <p><strong>Dealing with problems sensibly and realistically</strong>, based on practical constraints rather than abstract theory.</p>
        <hr />
        <p><strong>Example:</strong> She took a pragmatic approach to the redesign, shipping the most requested fixes first.</p>
        <p><strong>Contrast:</strong> Idealistic, dogmatic.</p>
      `,
      plainPromptText: 'Pragmatic',
      tags: ['academic', 'adjective'],
    },
    {
      id: 'starter-card-2',
      cardType: 'cloze',
      clozeText:
        'Because the evidence was {{c1::corroborated::confirmed by another source}} by three independent witnesses, the panel accepted the timeline.',
      clozeIndex: 1,
      frontHtml: '',
      backHtml: `
        <p><strong>Corroborate</strong> /kəˈrɒb.ə.reɪt/ · verb</p>
        <p>To confirm or give support to a statement, theory, or finding with independent evidence.</p>
        <p><strong>Common collocations:</strong> corroborate a story, corroborate findings, corroborating evidence.</p>
      `,
      plainPromptText:
        'Because the evidence was corroborated by three independent witnesses, the panel accepted the timeline.',
      tags: ['cloze', 'verb', 'academic'],
    },
    {
      id: 'starter-card-3',
      cardType: 'type-in',
      frontHtml: `
        <p><strong>Type the exact English spelling</strong></p>
        <p>Adjective meaning <strong>brief and clearly expressed</strong>, using no unnecessary words.</p>
        <p>Hint: starts with <strong>s</strong>, 8 letters, double <strong>c</strong>.</p>
      `,
      backHtml: `
        <p><strong>Succinct</strong> /səkˈsɪŋkt/ · adjective</p>
        <p><strong>Example:</strong> Keep your pull request summary succinct so reviewers can grasp the scope in seconds.</p>
        <p><strong>Origin:</strong> Latin succinctus, meaning tucked up or tightly bound.</p>
      `,
      plainPromptText: 'Succinct',
      expectedAnswer: 'succinct',
      tags: ['spelling', 'type-in', 'writing'],
    },
    {
      id: 'starter-card-4',
      cardType: 'basic',
      frontHtml: `
        <p><strong>Ubiquitous</strong></p>
        <p>/juːˈbɪk.wɪ.təs/ · adjective</p>
        <p>What does it describe, and when does it fit better than "common"?</p>
      `,
      backHtml: `
        <p><strong>Present, appearing, or found everywhere</strong> at the same time.</p>
        <hr />
        <p><strong>Nuance:</strong> Stronger than "common" — implies something feels unavoidable in daily life.</p>
        <p><strong>Example:</strong> Contactless payment terminals have become ubiquitous across transit systems.</p>
      `,
      plainPromptText: 'Ubiquitous',
      tags: ['adjective', 'nuance'],
    },
    {
      id: 'starter-card-5',
      cardType: 'cloze',
      clozeText:
        'The new safety protocol was designed to {{c1::mitigate::make less severe}} the risk of data loss during power outages.',
      clozeIndex: 1,
      frontHtml: '',
      backHtml: `
        <p><strong>Mitigate</strong> /ˈmɪt.ɪ.ɡeɪt/ · verb</p>
        <p>To make something harmful, unpleasant, or severe less intense or less damaging.</p>
        <p><strong>Usage note:</strong> You mitigate a risk, impact, or harm — not the goal itself.</p>
      `,
      plainPromptText:
        'The new safety protocol was designed to mitigate the risk of data loss during power outages.',
      tags: ['cloze', 'verb', 'business'],
    },
    {
      id: 'starter-card-6',
      cardType: 'type-in',
      frontHtml: `
        <p><strong>Type the exact English spelling</strong></p>
        <p>Verb meaning <strong>to adjust or provide space/needs for someone</strong>.</p>
        <p>Hint: starts with <strong>a</strong>, double <strong>c</strong> and double <strong>m</strong>.</p>
      `,
      backHtml: `
        <p><strong>Accommodate</strong> /əˈkɒm.ə.deɪt/ · verb</p>
        <p><strong>Memory aid:</strong> Large enough to hold two <strong>c</strong>s and two <strong>m</strong>s.</p>
        <p><strong>Example:</strong> The schedule was shifted by an hour to accommodate remote participants.</p>
      `,
      plainPromptText: 'Accommodate',
      expectedAnswer: 'accommodate',
      tags: ['spelling', 'type-in'],
    },
    {
      id: 'starter-card-7',
      cardType: 'basic',
      frontHtml: `
        <p><strong>Nuance</strong></p>
        <p>/ˈnjuː.ɑːns/ · noun</p>
        <p>Explain the meaning and give a natural phrase using this word.</p>
      `,
      backHtml: `
        <p><strong>A subtle difference or shade of meaning</strong>, expression, tone, or color.</p>
        <hr />
        <ul>
          <li><strong>Capture the nuance:</strong> Notice subtle distinctions in an argument.</li>
          <li><strong>Lose nuance:</strong> Oversimplify a complex topic into extremes.</li>
        </ul>
      `,
      plainPromptText: 'Nuance',
      tags: ['noun', 'writing'],
    },
    {
      id: 'starter-card-8',
      cardType: 'cloze',
      clozeText:
        'Rather than making an abrupt decision, the committee remained {{c1::deliberate::careful and unhurried}} in reviewing every proposal.',
      clozeIndex: 1,
      frontHtml: '',
      backHtml: `
        <p><strong>Deliberate</strong> /dɪˈlɪb.ər.ət/ · adjective</p>
        <p>1. Done consciously and intentionally. 2. Careful, measured, and unhurried in action or thought.</p>
        <p><strong>Pronunciation tip:</strong> Ends in /-ət/ as an adjective, and /-eɪt/ as a verb ("to deliberate").</p>
      `,
      plainPromptText:
        'Rather than making an abrupt decision, the committee remained deliberate in reviewing every proposal.',
      tags: ['cloze', 'adjective', 'nuance'],
    },
  ];

  const cards: CardRecord[] = rawCards.map((item, idx) => {
    const fsrsFields = createInitialFsrsFields(now + idx);
    const cleanFront = sanitizeCardHtml(item.frontHtml);
    const cleanBack = sanitizeCardHtml(item.backHtml);
    return {
      id: item.id,
      deckId: deck.id,
      noteId: `starter-note-${idx + 1}`,
      cardType: item.cardType,
      frontHtml: cleanFront,
      backHtml: cleanBack,
      plainPromptText: item.plainPromptText || htmlToPlainText(cleanFront),
      clozeText: item.clozeText,
      clozeIndex: item.clozeIndex,
      expectedAnswer: item.expectedAnswer,
      tags: item.tags,
      audioRefs: [],
      mediaRefs: [],
      ...fsrsFields,
    };
  });

  return { deck, cards };
}
