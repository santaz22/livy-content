/** Asks Claude to draft a card package for one new item. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { CalendarEvent, Content, DecodeWord, FactCard } from './schema';
import type { Item } from './sources';
import { claudeModel } from './claude';

export interface Draft {
  action: 'new' | 'skip' | 'update';
  reason?: string;
  card?: FactCard;
  updateCardId?: string;
  words?: DecodeWord[];
  events?: CalendarEvent[];
  eventOutcomes?: { id: string; outcome: string; cardId?: string }[];
}

const PROMPT = readFileSync(fileURLToPath(new URL('./prompt.md', import.meta.url)), 'utf8');

function contextFor(content: Content, today: string) {
  const recent = content.cards.slice(0, 40).map((c) => `- ${c.id} | ${c.kind} | ${c.what}`).join('\n');
  const words = content.words.map((w) => `${w.id} (${w.term})`).join(', ');
  const upcoming = content.calendar
    .filter((e) => !e.outcome)
    .map((e) => `- ${e.id} | ${e.date} | ${e.title}`)
    .join('\n');
  return `Today is ${today}.\n\nExisting cards (newest first):\n${recent}\n\nExisting Decode words: ${words}\n\nCalendar events without an outcome yet:\n${upcoming}`;
}

export async function draftWithClaude(item: Item, content: Content, today: string): Promise<Draft> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
  const model = await claudeModel(apiKey);

  const user = [
    contextFor(content, today),
    '\n\nNEW ITEM',
    `Source: ${item.source}`,
    `Type: ${item.type}`,
    `Title: ${item.title}`,
    `Date: ${item.date}`,
    `URL: ${item.url}`,
    item.text ? `\nOfficial text (may be trimmed):\n${item.text}` : '\nOfficial text: not available.',
  ].join('\n');

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 4000, system: PROMPT, messages: [{ role: 'user', content: user }] }),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);
  const body: any = await res.json();
  const text: string = (body.content ?? []).map((b: any) => b.text ?? '').join('');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('Claude did not return JSON');
  return JSON.parse(text.slice(start, end + 1)) as Draft;
}
