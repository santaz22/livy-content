import type { Content } from './schema';

/** Main's content plus what the drafts added: new cards, words and dates, and photos/coverage on existing cards. */
export function carryOver(main: Content, drafts: Content): Content {
  const out: Content = JSON.parse(JSON.stringify(main));
  for (const d of drafts.cards) {
    const m = out.cards.find((c) => c.id === d.id);
    if (!m) out.cards.push(d);
    else {
      if (!m.image && d.image) m.image = d.image;
      if (!m.coverage?.length && d.coverage?.length) m.coverage = d.coverage;
      if (!m.sides?.length && d.sides?.length) m.sides = d.sides;
    }
  }
  for (const w of drafts.words) if (!out.words.some((x) => x.id === w.id)) out.words.push(w);
  for (const e of drafts.calendar) {
    const m = out.calendar.find((x) => x.id === e.id);
    if (!m) out.calendar.push(e);
    else if (!m.outcome && e.outcome) Object.assign(m, { outcome: e.outcome, cardId: e.cardId });
  }
  // Vetoes are counted by the watcher, not the numbers job: keep the higher count.
  const dv = drafts.stats.tiles.find((t) => t.id === 'vetoes');
  const mv = out.stats.tiles.find((t) => t.id === 'vetoes');
  if (dv && mv && Number(dv.value) > Number(mv.value)) {
    mv.value = dv.value;
    const dr = drafts.stats.comparisons.find((x) => x.id === 'vetoes-same-day')?.rows.find((r) => r.id === 'trump-2');
    const mr = out.stats.comparisons.find((x) => x.id === 'vetoes-same-day')?.rows.find((r) => r.id === 'trump-2');
    if (dr && mr) mr.value = dr.value;
  }
  out.cards.sort((a, b) => b.when.localeCompare(a.when));
  out.calendar.sort((a, b) => a.date.localeCompare(b.date));
  return out;
}
