/**
 * Livy content format, version 1.
 * Follows the Livy Fact Rulebook: a card cannot exist without who, what,
 * when and a source. This file is shared word for word with the
 * livy-content repo (watcher/schema.ts). Change both together.
 */

export const SCHEMA_VERSION = 1;

/** Statement types and tags (rulebook section 5). The feed shows three families: actions, quotes, promises. */
export type FactTag = 'action' | 'checkable_claim' | 'opinion' | 'promise' | 'reported';

/** Source tiers (rulebook section 4). 1 = official record, 2 = major outlet with named sourcing. */
export type SourceTier = 1 | 2;

export interface Source {
  name: string;
  url: string;
  tier: SourceTier;
}

export interface Picture {
  url: string;
  credit: string;
  alt: string;
}

export type Lean = 'left' | 'center' | 'right';
export type PromiseStatus = 'open' | 'in-progress' | 'kept' | 'no-movement' | 'broken';

export interface FactCard {
  id: string;
  leader: string;
  tag: FactTag;
  /** Short category shown above the headline, e.g. "Executive order". */
  kind: string;
  who: string;
  onBehalf?: boolean;
  /** Feed headline: short and to the point (max 70 characters). For quotes, the exact words. */
  headline: string;
  /** The Decode word underlined inside the headline, if any. */
  headlineTerm?: { text: string; id: string };
  /** The full fact: neutral verb + object. Shown on the story page. */
  what: string;
  details?: string[];
  /** For quote cards: who said it and where. */
  quote?: { speaker: string; context: string };
  /** For checkable claims: the official number next to the claim. */
  dataCheck?: { label: string; value: string; source: string; url: string };
  /** For promise cards. */
  promise?: { status: PromiseStatus; deadline?: string; statusNote: string };
  keyQuote?: { text: string; attribution: string };
  /** ISO date or date-time. The date of the action, not of the reporting. */
  when: string;
  source: Source;
  moreSources?: Source[];
  firstReportedBy?: string;
  image?: Picture;
  /** How outlets covered it. Lean comes from the rating named in Methodology. */
  coverage?: { outlet: string; lean: Lean; headline: string; url: string }[];
  /** What each side argues: quoted from named, on-record sources only. */
  sides?: { label: string; quote: string; speaker: string; url: string }[];
  whyItMatters?: string[];
  terms?: string[];
  related?: { stat?: string; cards?: string[]; events?: string[] };
  /** Shareable milestone (e.g. a first veto override). */
  milestone?: { title: string; comparison: string };
  correction?: { at: string; note: string };
}

export interface DecodeWord {
  id: string;
  term: string;
  unit: 'basics' | 'government' | 'elections' | 'courts' | 'economy' | 'world';
  level: number;
  pronunciation?: string;
  definition: string;
  definitionSource: string;
  whyItExists: string;
  related: string[];
  check: { question: string; options: string[]; answer: number; explain: string };
  /** Words with two names: one equal entry per party. */
  twoNames?: {
    lawName: string;
    sides: { party: 'Republicans' | 'Democrats'; name: string; argument: string }[];
  };
}

export interface StatTile {
  id: string;
  label: string;
  value: string;
  sub: string;
  source: Source;
}

/** One measure compared at the same day in office. Values are null when not yet sourced. */
export interface Comparison {
  id: string;
  title: string;
  unit: string;
  highlight: string;
  opinion?: boolean;
  rows: { id: string; name: string; years: string; value: number | null; extra?: string }[];
  /** Cumulative points (day in office → count) for the pace chart. */
  pace?: { id: string; points: [number, number][] }[];
  note: string;
  source: Source;
  status?: 'ready' | 'pending';
}

export type EventKind = 'his' | 'congress' | 'courts' | 'deadline' | 'elections' | 'economy' | 'world';
export type Certainty = 'confirmed' | 'expected' | 'deadline';

export interface CalendarEvent {
  id: string;
  leader: string;
  date: string;
  title: string;
  detail?: string;
  kind: EventKind;
  certainty: Certainty;
  source: Source;
  outcome?: string;
  cardId?: string;
  alert?: boolean;
  /** The "Why it matters" explainer for this date. */
  explain?: { decided: string; ifYes?: string; ifNo?: string; presidentCan?: string; terms?: string[] };
}

export interface Leader {
  id: string;
  country: string;
  title: string;
  name: string;
  initials: string;
  region: 'americas' | 'europe' | 'asia' | 'africa' | 'oceania' | 'middle-east';
  role: 'president' | 'prime-minister' | 'other';
  live: boolean;
}

export interface TrackedPromise {
  id: string;
  text: string;
  said: string;
  saidWhere: string;
  source: Source;
  status: PromiseStatus;
  deadline?: string;
  statusNote: string;
  statusUrl?: string;
}

export interface Profile {
  leader: string;
  ordinal: string;
  party: string;
  termStart: string;
  termEnd: string;
  portrait?: Picture;
  about: {
    born: string;
    birthplace: string;
    education: string;
    educationNote: string;
    vp: string;
    vpSince: string;
    path: { year: string; text: string }[];
    positions: { topic: string; quote: string; event: string; date: string; url: string }[];
  };
  thisWeek: { label: string; value: string }[];
  country: { id: string; label: string; now: string; nowNote: string; then: string; thenNote: string; source: Source }[];
  approval:
    | { status: 'pending'; note: string }
    | { status: 'ready'; approve: number; disapprove: number; asOf: string; polls: { pollster: string; dates: string; sample: string; approve: number; url: string }[] };
  promises: TrackedPromise[];
}

export interface Content {
  schemaVersion: number;
  updatedAt: string;
  leaders: Leader[];
  cards: FactCard[];
  words: DecodeWord[];
  stats: { asOf: string; day: number; tiles: StatTile[]; comparisons: Comparison[]; comingSoon: string[] };
  calendar: CalendarEvent[];
  profile: Profile;
}
