/**
 * Livy content format, version 1.
 * Follows the Livy Fact Rulebook: a card cannot exist without who, what,
 * when and a source. This file is shared word for word with the
 * livy-content repo (watcher/schema.ts). Change both together.
 */

export const SCHEMA_VERSION = 1;

/** Statement types and tags (rulebook section 5). */
export type FactTag = 'action' | 'checkable_claim' | 'opinion' | 'promise' | 'reported';

/** Source tiers (rulebook section 4). 1 = official record, 2 = major outlet with named sourcing. */
export type SourceTier = 1 | 2;

export interface Source {
  name: string;
  url: string;
  tier: SourceTier;
}

export interface FactCard {
  id: string;
  leader: string; // leader id, e.g. "us"
  tag: FactTag;
  /** Short category shown above the headline, e.g. "Executive order". */
  kind: string;
  who: string;
  onBehalf?: boolean;
  /** The fact itself: neutral verb + object. */
  what: string;
  /** Plain facts that add detail. No adjectives, motives or predictions. */
  details?: string[];
  /** Exact words, with who said them and where. */
  keyQuote?: { text: string; attribution: string };
  /** ISO date ("2026-12-16") or date-time with offset. The date of the action, not of the reporting. */
  when: string;
  source: Source;
  moreSources?: Source[];
  firstReportedBy?: string;
  /** Neutral context: how the mechanism works, history, what comes next on the calendar. */
  whyItMatters?: string[];
  /** Decode word ids used in this card. */
  terms?: string[];
  related?: { stat?: string; cards?: string[]; events?: string[] };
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

export interface Comparison {
  id: string;
  title: string;
  unit: string;
  /** Row id of the current leader, highlighted in the chart. */
  highlight: string;
  rows: { id: string; name: string; years: string; value: number; extra?: string }[];
  note: string;
  source: Source;
}

export type EventKind = 'congress' | 'white-house' | 'economy' | 'courts' | 'deadline' | 'world';
export type Certainty = 'confirmed' | 'expected' | 'deadline';

export interface CalendarEvent {
  id: string;
  leader: string;
  /** ISO date or date-time with offset. */
  date: string;
  title: string;
  detail?: string;
  kind: EventKind;
  certainty: Certainty;
  source: Source;
  /** Filled in after the event happens. */
  outcome?: string;
  cardId?: string;
  /** Schedule a local reminder on the phone. */
  alert?: boolean;
}

export interface Leader {
  id: string;
  country: string;
  title: string;
  name?: string;
  live: boolean;
}

export interface Content {
  schemaVersion: number;
  updatedAt: string;
  leaders: Leader[];
  cards: FactCard[];
  words: DecodeWord[];
  stats: { asOf: string; tiles: StatTile[]; comparisons: Comparison[]; comingSoon: string[] };
  calendar: CalendarEvent[];
}
