/**
 * Checks a downloaded content file before the app shows it.
 * Shared word for word with livy-content (watcher/validate.ts).
 * Returns a list of problems; an empty list means the file is safe to use.
 */
import { SCHEMA_VERSION, type Content } from './schema';

const TAGS = ['action', 'checkable_claim', 'opinion', 'promise', 'reported'];
const KINDS = ['his', 'congress', 'courts', 'deadline', 'elections', 'economy', 'world'];
const LEANS = ['left', 'center', 'right'];
const PROMISE = ['open', 'in-progress', 'kept', 'no-movement', 'broken'];
const CERTAINTY = ['confirmed', 'expected', 'deadline'];

/** Loaded words the rulebook bans from fact text (section 2). */
export const BANNED_WORDS = [
  'slammed', 'blasted', 'controversial', 'caved', 'doubled down', 'shocking', 'stunning',
  'outrageous', 'radical', 'disastrous', 'historic', 'brave', 'cowardly', 'unprecedented',
  'finally', 'admitted', 'claimed', 'bombshell', 'destroyed', 'humiliated', 'lashed out',
  'ripped', 'torched', 'meltdown', 'chaos', 'scheme', 'regime', 'landmark',
];

const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isUrl = (v: unknown) => isStr(v) && /^https:\/\//.test(v);
const isDate = (v: unknown) => isStr(v) && !Number.isNaN(Date.parse(v));

function checkSource(s: any, where: string, errors: string[]) {
  if (!s || !isStr(s.name) || !isUrl(s.url) || (s.tier !== 1 && s.tier !== 2)) {
    errors.push(`${where}: source needs a name, an https url and tier 1 or 2`);
  }
}

export function findBannedWords(text: string): string[] {
  const t = text.toLowerCase();
  return BANNED_WORDS.filter((w) => new RegExp(`\\b${w}\\b`).test(t));
}

/**
 * strict: editorial rules for new content (the watcher and the Check content workflow).
 * The app checks without strict, so an older file that misses an editorial rule still loads.
 */
export function validateContent(data: any, opts: { strict?: boolean } = {}): string[] {
  const errors: string[] = [];
  if (!data || typeof data !== 'object') return ['not a JSON object'];
  if (data.schemaVersion !== SCHEMA_VERSION) errors.push(`schemaVersion must be ${SCHEMA_VERSION}`);
  if (!isDate(data.updatedAt)) errors.push('updatedAt must be a date');
  for (const key of ['leaders', 'cards', 'words', 'calendar']) {
    if (!Array.isArray(data[key])) errors.push(`${key} must be a list`);
  }
  if (errors.length) return errors;

  const c = data as Content;
  const wordIds = new Set(c.words.map((w) => w.id));
  const cardIds = new Set<string>();

  for (const card of c.cards) {
    const where = `card ${card?.id ?? '?'}`;
    if (!isStr(card.id) || cardIds.has(card.id)) errors.push(`${where}: id missing or repeated`);
    cardIds.add(card.id);
    if (!isStr(card.leader)) errors.push(`${where}: leader missing`);
    if (!TAGS.includes(card.tag)) errors.push(`${where}: unknown tag`);
    if (!isStr(card.kind) || !isStr(card.who)) errors.push(`${where}: kind and who are required`);
    if (!isStr(card.what)) errors.push(`${where}: what is required`);
    else if (card.what.length > 160) errors.push(`${where}: what is over 160 characters`);
    if (!isStr(card.headline)) errors.push(`${where}: headline is required`);
    else if (card.headline.length > 70) errors.push(`${where}: headline is over 70 characters (keep it short)`);
    if (card.headlineTerm && (!card.headline?.includes(card.headlineTerm.text) || !wordIds.has(card.headlineTerm.id))) {
      errors.push(`${where}: headlineTerm must appear in the headline and be a Decode word`);
    }
    if ((card.tag === 'checkable_claim' || card.tag === 'opinion') && !card.quote) errors.push(`${where}: quote cards need quote.speaker and quote.context`);
    if (card.tag === 'promise' && (!card.promise || !PROMISE.includes(card.promise.status))) errors.push(`${where}: promise cards need a promise status`);
    (Array.isArray(card.coverage) ? card.coverage : []).forEach((c, i) => {
      if (!isStr(c.outlet) || !isStr(c.headline) || !isUrl(c.url) || !LEANS.includes(c.lean)) errors.push(`${where}: coverage[${i}] needs outlet, headline, url and lean`);
    });
    (Array.isArray(card.sides) ? card.sides : []).forEach((x, i) => {
      if (!isStr(x.label) || !isStr(x.quote) || !isStr(x.speaker) || !isUrl(x.url)) errors.push(`${where}: sides[${i}] needs label, quote, speaker and url`);
    });
    for (const key of ['details', 'whyItMatters', 'terms'] as const) {
      const v = card[key] as unknown;
      if (v !== undefined && (!Array.isArray(v) || !v.every(isStr))) errors.push(`${where}: ${key} must be a list of text items`);
    }
    if (card.coverage !== undefined && !Array.isArray(card.coverage)) errors.push(`${where}: coverage must be a list`);
    if (card.sides !== undefined && !Array.isArray(card.sides)) errors.push(`${where}: sides must be a list`);
    if (opts.strict && card.tag === 'action' && !card.image) errors.push(`${where}: action cards need a photo (image)`);
    if (card.image && (!isUrl(card.image.url) || !isStr(card.image.credit))) errors.push(`${where}: image needs an https url and a credit`);
    if (!isDate(card.when)) errors.push(`${where}: when must be a date`);
    checkSource(card.source, where, errors);
    card.moreSources?.forEach((s, i) => checkSource(s, `${where} moreSources[${i}]`, errors));
    for (const t of Array.isArray(card.terms) ? card.terms : []) if (!wordIds.has(t)) errors.push(`${where}: unknown Decode word "${t}"`);
    const text = [card.tag === 'action' ? card.headline : '', card.what, ...(Array.isArray(card.details) ? card.details : [])].join(' ');
    const banned = findBannedWords(text);
    if (banned.length) errors.push(`${where}: loaded words in fact text: ${banned.join(', ')}`);
  }

  const seenWords = new Set<string>();
  for (const w of c.words) {
    const where = `word ${w?.id ?? '?'}`;
    if (!isStr(w.id) || seenWords.has(w.id)) errors.push(`${where}: id missing or repeated`);
    seenWords.add(w.id);
    if (!isStr(w.term) || !isStr(w.definition) || !isStr(w.definitionSource) || !isStr(w.whyItExists)) {
      errors.push(`${where}: term, definition, source and whyItExists are required`);
    }
    const ch = w.check;
    if (!ch || !isStr(ch.question) || !Array.isArray(ch.options) || ch.options.length < 2 || !(ch.answer >= 0 && ch.answer < ch.options.length)) {
      errors.push(`${where}: quick check is incomplete`);
    }
    if (w.twoNames && w.twoNames.sides.length !== 2) errors.push(`${where}: two names needs exactly two sides`);
  }

  const eventIds = new Set<string>();
  for (const e of c.calendar) {
    const where = `event ${e?.id ?? '?'}`;
    if (eventIds.has(e.id)) errors.push(`${where}: id repeated`);
    eventIds.add(e.id);
    if (!isStr(e.id) || !isStr(e.title) || !isDate(e.date)) errors.push(`${where}: id, title and date are required`);
    if (!KINDS.includes(e.kind)) errors.push(`${where}: unknown kind`);
    if (!CERTAINTY.includes(e.certainty)) errors.push(`${where}: unknown certainty`);
    checkSource(e.source, where, errors);
    if (e.cardId && !cardIds.has(e.cardId)) errors.push(`${where}: links to missing card ${e.cardId}`);
  }

  if (!data.profile || !isStr(data.profile.termStart) || !Array.isArray(data.profile.promises)) errors.push('profile is missing or incomplete');

  if (!data.stats || !Array.isArray(data.stats.tiles) || !Array.isArray(data.stats.comparisons)) {
    errors.push('stats must have tiles and comparisons');
  } else {
    data.stats.tiles.forEach((t: any) => checkSource(t.source, `stat ${t.id}`, errors));
    data.stats.comparisons.forEach((t: any) => checkSource(t.source, `comparison ${t.id}`, errors));
  }

  return errors;
}
