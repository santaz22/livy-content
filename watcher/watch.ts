/**
 * Livy watcher. Runs every 15 minutes on GitHub Actions.
 *
 * 1. Checks official sources for new items (no AI, no cost).
 * 2. For each new item, asks Claude to draft the card, Decode words and calendar dates.
 * 3. Runs the rulebook checks.
 * 4. Adds everything that passes to ONE open pull request ("watcher/drafts").
 *    Merging that pull request is what publishes it to the app.
 *
 * Flags: --dry (fake items, no Claude, no git; prints the pull request text)
 *        --bootstrap (mark everything currently in the sources as seen, draft nothing)
 */
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { draftWithClaude, type Draft } from './draft';
import { coverageAndSides, extrasNote, findPhoto } from './extras';
import { carryOver } from './merge';
import type { CalendarEvent, Content, FactCard, Source } from './schema';
import { attachText, congress, executiveOrderCount, federalRegister, linkWorks, normTitle, whiteHouse, type Item } from './sources';
import { validateContent } from './validate';

const DRY = process.argv.includes('--dry');
const BOOTSTRAP = process.argv.includes('--bootstrap');
const BRANCH = 'watcher/drafts';
const ROOT = process.cwd();
const STATE_FILE = join(ROOT, 'watcher/state.json');
const DRAFTS_DIR = join(ROOT, '..', 'livy-drafts');
const MAX_ITEMS_PER_RUN = 6; // caps Claude spend if a source dumps many items at once
const EXTRAS_AFTER_HOURS = 2; // give outlets time to publish before looking for coverage
const EXTRAS_MAX_TRIES = 3; // then give up; an editor can add coverage by hand
const hoursSince = (isoTime: string) => (Date.now() - new Date(isoTime).getTime()) / 3600000;

interface State {
  seen: string[];
  titles: Record<string, string>; // normalized title -> card id
  lastRun?: string;
  /** Cards waiting for coverage: card id -> { first: when drafted, tries }. */
  extras?: Record<string, { first: string; tries: number }>;
}

const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); // YYYY-MM-DD in Washington time
const sh = (cmd: string, cwd = ROOT) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const readJson = <T>(p: string, fallback: T): T => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback);
const writeJson = (p: string, v: unknown) => writeFileSync(p, JSON.stringify(v, null, 2) + '\n');

/** The Constitution's 10-day clock: 10 days after presentment, Sundays excepted. */
export function signOrVetoDeadline(presented: string) {
  const d = new Date(`${presented}T12:00:00Z`);
  let counted = 0;
  while (counted < 10) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0) counted++;
  }
  return d.toISOString().slice(0, 10);
}

function fakeItems(): Item[] {
  return [
    { key: `dry:eo:${today}`, source: 'white-house', type: 'Executive Orders', title: 'Example Order on Federal Example Policy', date: today, url: 'https://www.whitehouse.gov/presidential-actions/' },
    { key: `dry:presented:${today}`, source: 'congress', type: 'Presented to President.', title: 'H.R. 9999: Example Act of 2026', date: today, url: 'https://www.congress.gov/bill/119th-congress/house-bill/9999', meta: { billType: 'HR', number: 9999 } },
  ];
}

function fakeDraft(item: Item): Draft {
  return {
    action: 'new',
    card: {
      id: `${item.date}-example-order`,
      leader: 'us',
      tag: 'action',
      kind: 'Executive order',
      who: 'President',
      headline: 'Orders a review of an example policy.',
      what: 'Directs agencies to review an example policy within 30 days.',
      details: ['This is a dry-run card made by the watcher test, not real news.'],
      when: item.date,
      source: { name: 'White House', url: item.url, tier: 1 },
      whyItMatters: ['Dry run only.'],
      terms: ['executive-order'],
      related: { stat: 'eos' },
    },
  };
}

/** Claude sometimes writes a list as one sentence. Turn those into lists so the app never gets the wrong shape. */
function normalizeCard(card: FactCard): FactCard {
  const out: any = { ...card };
  for (const key of ['details', 'whyItMatters', 'terms']) {
    const v = out[key];
    if (typeof v === 'string') out[key] = v.trim() ? [v.trim()] : undefined;
  }
  return out as FactCard;
}

const OFFICIAL_PORTRAIT = { url: 'https://www.whitehouse.gov/wp-content/uploads/2026/01/President-Donald-Trump-Official-Presidential-Portrait.png-1-1.jpg', credit: 'Official portrait, The White House', alt: 'Official portrait of President Donald J. Trump' };
const portraitOf = (c: Content) => c.profile?.portrait ?? OFFICIAL_PORTRAIT;

function fakeExtras() {
  return {
    coverage: [{ outlet: 'Reason', lean: 'center' as const, headline: 'Example headline (dry run)', url: 'https://reason.com/example' }],
    sides: [{ label: 'Example position', quote: 'Example quote (dry run)', speaker: 'Example Speaker', url: 'https://www.whitehouse.gov/example' }],
    dropped: ['Coverage "Example" (https://example.com/x): example.com is not on the outlets list'],
  };
}

async function gather(errors: string[]): Promise<Item[]> {
  if (DRY) return fakeItems();
  const jobs: [string, Promise<Item[]>][] = [
    ['Federal Register', federalRegister()],
    ['White House', whiteHouse()],
  ];
  if (process.env.CONGRESS_API_KEY) jobs.push(['Congress.gov', congress(process.env.CONGRESS_API_KEY)]);
  else errors.push('CONGRESS_API_KEY not set: skipped Congress.gov');
  const out: Item[] = [];
  for (const [name, job] of jobs) {
    try {
      out.push(...(await job));
    } catch (e) {
      errors.push(`${name} could not be read: ${String(e)}`);
    }
  }
  return out;
}

function renderCard(c: FactCard, events: CalendarEvent[]) {
  const lines = [`### ${c.kind}: ${c.headline}`, c.what, `*${c.who} · ${c.when}* · [${c.source.name}](${c.source.url})`];
  for (const d of [c.details ?? []].flat()) lines.push(`- ${d}`);
  if (c.whyItMatters?.length) lines.push('', '**Why it matters**', ...[c.whyItMatters].flat().map((w) => `- ${w}`));
  if (c.terms?.length) lines.push('', `**Decode:** ${[c.terms].flat().join(', ')}`);
  if (events.length) lines.push('', '**Calendar:** ' + events.map((e) => `${e.date} ${e.title}`).join('; '));
  return lines.join('\n');
}

/**
 * The drafts branch = today's main + everything still waiting for review.
 * Rebuilt from main on every run (main changes daily: numbers, your edits), so a git merge can never
 * get stuck. Waiting cards, words and dates are carried over from the old drafts branch by id.
 */
function ensureDraftsWorktree(): string {
  if (DRY) {
    mkdirSync(join(DRAFTS_DIR, 'docs'), { recursive: true });
    if (!existsSync(join(DRAFTS_DIR, 'docs/content.json'))) writeFileSync(join(DRAFTS_DIR, 'docs/content.json'), readFileSync(join(ROOT, 'docs/content.json')));
    return DRAFTS_DIR;
  }
  sh('git fetch origin --prune');
  const remoteHasBranch = sh(`git ls-remote --heads origin ${BRANCH}`).length > 0;
  let waiting: Content | undefined;
  let notes = '';
  if (remoteHasBranch) {
    try {
      waiting = JSON.parse(sh(`git show origin/${BRANCH}:docs/content.json`));
    } catch {
      waiting = undefined;
    }
    try {
      notes = sh(`git show origin/${BRANCH}:watcher/pr-notes.md`);
    } catch {
      notes = '';
    }
  }
  if (existsSync(DRAFTS_DIR)) sh(`git worktree remove --force ${DRAFTS_DIR}`);
  sh(`git worktree add -B ${BRANCH} ${DRAFTS_DIR} origin/main`);
  // If the last drafts pull request was merged, everything in it is already on main: start the notes fresh.
  const prOpen = remoteHasBranch && sh(`gh pr list --head ${BRANCH} --state open --json number --jq ".[0].number"`).length > 0;
  if (waiting && prOpen) {
    const mainPath = join(DRAFTS_DIR, 'docs/content.json');
    writeJson(mainPath, carryOver(readJson<Content>(mainPath, null as unknown as Content), waiting));
    mkdirSync(join(DRAFTS_DIR, 'watcher'), { recursive: true });
    writeFileSync(join(DRAFTS_DIR, 'watcher/pr-notes.md'), notes.trim() + '\n');
  }
  return DRAFTS_DIR;
}

async function main() {
  const state = readJson<State>(STATE_FILE, { seen: [], titles: {} });
  const seen = new Set(state.seen);
  const errors: string[] = [];
  const items = await gather(errors);
  const fresh = items.filter((i) => !seen.has(i.key));
  console.log(`Checked ${items.length} items, ${fresh.length} new.`);

  if (BOOTSTRAP || (state.seen.length === 0 && !DRY)) {
    // First run: remember what's already out there instead of drafting old news.
    for (const i of items) seen.add(i.key);
    saveState(state, seen);
    console.log(`Bootstrap: marked ${items.length} items as seen.`);
    return;
  }
  const extrasDue = Object.entries(state.extras ?? {}).some(([, x]) => hoursSince(x.first) >= EXTRAS_AFTER_HOURS);
  const photosDue = readJson<Content>(join(ROOT, 'docs/content.json'), { cards: [] } as unknown as Content).cards.some((c) => c.tag === 'action' && !c.image);
  if (fresh.length === 0 && !extrasDue && !photosDue && !DRY) {
    if (errors.length) console.warn(errors.join('\n'));
    return;
  }

  const dir = ensureDraftsWorktree();
  const contentPath = join(dir, 'docs/content.json');
  const content = readJson<Content>(contentPath, null as unknown as Content);
  const notes: string[] = [];
  const attention: string[] = [];
  let changed = false;

  const byTitle = (t: string) => state.titles[normTitle(t)];

  // Photos for action cards that don't have one yet (older cards). A few searches per run.
  let photoSearches = 0;
  for (const card of content.cards) {
    if (card.tag !== 'action' || card.image) continue;
    // Every action card must have a photo before anything else is checked, so new drafts aren't blocked.
    // The first few get a web search; the rest use their own page's photo or the portrait (swap later if you like).
    const search = !DRY && photoSearches < 6;
    if (search) photoSearches++;
    const found = DRY ? { image: portraitOf(content), how: 'portrait' as const } : await findPhoto(card, portraitOf(content), { search });
    card.image = found.image;
    notes.push(`- Photo for **${card.id}**: ${found.how === 'portrait' ? 'no event photo found, using the official portrait' : `[${found.image.credit}](${found.image.url})${found.how === 'search' ? ' (found by search, check it shows this event)' : ''}`}.`);
    changed = true;
  }


  for (const item of fresh.slice(0, MAX_ITEMS_PER_RUN)) {
    seen.add(item.key);

    // Same action, seen before from another official source (White House first, Federal Register days later).
    const existingId = byTitle(item.title);
    if (existingId) {
      const card = content.cards.find((c) => c.id === existingId);
      if (card && item.source === 'federal-register' && card.source.name !== 'Federal Register') {
        const old: Source = card.source;
        card.source = { name: 'Federal Register', url: item.url, tier: 1 };
        card.moreSources = [old, ...(card.moreSources ?? [])];
        notes.push(`- Updated **${card.id}**: the Federal Register copy is now the main source.`);
        changed = true;
      }
      continue;
    }

    // Bill presented to the President: the 10-day clock starts. No AI needed.
    if (item.source === 'congress' && /presented to president/i.test(item.type)) {
      const due = signOrVetoDeadline(item.date);
      const id = `e-${due}-${normTitle(item.title).replace(/ /g, '-').slice(0, 40)}`;
      if (!content.calendar.some((e) => e.id === id)) {
        content.calendar.push({
          id, leader: 'us', date: due, title: `Deadline to sign or veto ${item.title.split(':')[0]}`,
          detail: `${item.title}. Reached the President on ${item.date}; 10 days, not counting Sundays.`,
          kind: 'deadline', certainty: 'deadline', source: { name: 'Congress.gov', url: item.url, tier: 1 }, alert: true,
        });
        notes.push(`- Calendar: **${item.title}** reached the President. Deadline to act: **${due}**.`);
        changed = true;
      }
      continue;
    }

    let draft: Draft;
    try {
      draft = DRY ? fakeDraft(item) : await draftWithClaude(await attachText(item), content, today);
    } catch (e) {
      attention.push(`- **${item.title}** ([source](${item.url})): drafting failed: ${String(e)}`);
      seen.delete(item.key); // try again next run
      continue;
    }

    if (draft.action === 'skip') {
      notes.push(`- Skipped *${item.title}*: ${draft.reason ?? 'no reason given'}`);
      continue;
    }
    if (draft.action === 'update' || !draft.card) {
      notes.push(`- *${item.title}* matches existing card ${draft.updateCardId ?? '?'}: ${draft.reason ?? ''}`);
      continue;
    }

    // Try the package on a copy; only keep it if the whole file still passes the rulebook checks.
    const trial: Content = JSON.parse(JSON.stringify(content));
    const card = normalizeCard({ ...draft.card, leader: 'us' });
    let photoHow = '';
    if (card.tag === 'action' && !card.image) {
      const found = DRY ? { image: portraitOf(content), how: 'portrait' as const } : await findPhoto({ ...card, moreSources: [{ name: 'White House', url: item.url, tier: 1 }, ...(card.moreSources ?? [])] }, portraitOf(content), { search: true });
      card.image = found.image;
      photoHow = found.how;
    }
    const uniq = <T extends { id: string }>(list: T[]) => list.filter((x, i) => list.findIndex((y) => y.id === x.id) === i);
    const events = uniq(draft.events ?? []).filter((e) => !trial.calendar.some((x) => x.id === e.id));
    const newWords = uniq(draft.words ?? []).filter((w) => !trial.words.some((x) => x.id === w.id));
    if (events.length) card.related = { ...card.related, events: [...new Set([...(card.related?.events ?? []), ...events.map((e) => e.id)])] };
    if (trial.cards.some((c) => c.id === card.id)) card.id = `${card.id}-${item.key.slice(-4).replace(/\W/g, '')}`;
    trial.cards.unshift(card);
    trial.words.push(...newWords);
    trial.calendar.push(...events);
    for (const o of draft.eventOutcomes ?? []) {
      const ev = trial.calendar.find((e) => e.id === o.id);
      if (ev) Object.assign(ev, { outcome: o.outcome, cardId: o.cardId ?? card.id });
    }
    if (/vetoed by president|pocket vetoed/i.test(item.type)) bumpVetoes(trial);

    const problems = validateContent(trial, { strict: true });
    if (problems.length) {
      attention.push(`- **${item.title}** ([source](${item.url})) was NOT added. Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}\n\n  <details><summary>Draft</summary>\n\n  \`\`\`json\n${JSON.stringify(draft, null, 2)}\n  \`\`\`\n  </details>`);
      continue;
    }
    const linkOk = DRY || (await linkWorks(card.source.url));
    state.extras = { ...(state.extras ?? {}), [card.id]: { first: new Date().toISOString(), tries: 0 } };
    Object.assign(content, trial);
    state.titles[normTitle(item.title)] = card.id;
    notes.push(renderCard(card, events) + (card.image ? `\n\n${extrasNote({ ...card, coverage: undefined, sides: undefined }, [])}${photoHow === 'portrait' ? ' (No event photo found, so it uses the official portrait. Swap in a better one if you have it.)' : photoHow === 'search' ? ' (Found by search on an official site.)' : ''}` : '') + (newWords.length ? `\n\n**New Decode words:** ${newWords.map((w) => w.term).join(', ')}` : '') + (linkOk ? '' : '\n\n⚠️ The source link did not open from the watcher. Check it before merging.'));
    changed = true;
  }

  // Coverage and each side: a couple of hours after drafting, while the card is still waiting in the pull request.
  for (const [id, x] of Object.entries(state.extras ?? {})) {
    const card = content.cards.find((c) => c.id === id);
    if (!card || card.coverage?.length || x.tries >= EXTRAS_MAX_TRIES) {
      delete state.extras![id];
      continue;
    }
    if (hoursSince(x.first) < EXTRAS_AFTER_HOURS && !DRY) continue;
    x.tries++;
    try {
      const found = DRY ? fakeExtras() : await coverageAndSides(card);
      const trial: Content = JSON.parse(JSON.stringify(content));
      const t = trial.cards.find((c) => c.id === id)!;
      if (found.coverage.length) t.coverage = found.coverage;
      if (found.sides.length) t.sides = found.sides;
      const problems = validateContent(trial, { strict: true });
      if (problems.length) {
        attention.push(`- Coverage for **${id}** was not added: ${problems.join('; ')}`);
        continue;
      }
      if (!found.coverage.length && !found.sides.length) {
        if (x.tries >= EXTRAS_MAX_TRIES) notes.push(`- No coverage found for **${id}** after ${x.tries} tries. Add it by hand if you want it.`);
        continue;
      }
      Object.assign(content, trial);
      notes.push(`### Extras for ${id}\n\n${extrasNote(t, found.dropped)}`);
      delete state.extras![id];
      changed = true;
    } catch (e) {
      errors.push(`Extras for ${id}: ${String(e)}`);
    }
  }

  if (!DRY) {
    try {
      changed = (await refreshEoCount(content)) || changed;
    } catch (e) {
      errors.push(`EO count not refreshed: ${String(e)}`);
    }
  }

  if (changed || attention.length) {
    content.cards.sort((a, b) => b.when.localeCompare(a.when));
    content.calendar.sort((a, b) => a.date.localeCompare(b.date));
    content.updatedAt = new Date().toISOString();
    writeJson(contentPath, content);
    publishDrafts(dir, notes, attention, errors);
  }
  saveState(state, seen);
}

function bumpVetoes(c: Content) {
  const tile = c.stats.tiles.find((t) => t.id === 'vetoes');
  if (tile) tile.value = String(Number(tile.value) + 1);
  const row = c.stats.comparisons.find((x) => x.id === 'vetoes-same-day')?.rows.find((r) => r.id === 'trump-2');
  if (row) row.value = (row.value ?? 0) + 1;
  c.stats.asOf = today;
}

async function refreshEoCount(c: Content) {
  const eo = await executiveOrderCount();
  const tile = c.stats.tiles.find((t) => t.id === 'eos');
  if (!tile || !eo.count || String(eo.count) === tile.value) return false;
  tile.value = String(eo.count);
  tile.sub = `This term: EO ${eo.firstEo} (Jan 20, 2025) to EO ${eo.latestEo}${eo.latestDate ? ` (${eo.latestDate})` : ''}.`;
  c.stats.asOf = today;
  return true;
}

function publishDrafts(dir: string, notes: string[], attention: string[], errors: string[]) {
  const notesFile = join(dir, 'watcher/pr-notes.md');
  mkdirSync(join(dir, 'watcher'), { recursive: true });
  const stamp = new Date().toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
  const section = [`## ${stamp} ET`, ...notes, ...(attention.length ? ['', '**Needs your attention**', ...attention] : []), ...(errors.length ? ['', '<sub>' + errors.join(' · ') + '</sub>'] : [])].join('\n\n');
  const previous = existsSync(notesFile) ? readFileSync(notesFile, 'utf8') : '';
  writeFileSync(notesFile, `${section}\n\n---\n\n${previous}`);
  const body = `New drafts from the watcher. **Merge to publish them in the app.** Edit any card in "Files changed" first if the wording needs work, or close this pull request to reject everything in it.\n\n${readFileSync(notesFile, 'utf8')}`.slice(0, 60000);

  if (DRY) {
    console.log('\n----- PULL REQUEST TEXT (dry run) -----\n');
    console.log(body);
    return;
  }
  sh('git add docs/content.json watcher/pr-notes.md', dir);
  try {
    sh(`git commit -m "Watcher drafts ${today}"`, dir);
  } catch {
    return; // nothing changed
  }
  sh(`git push --force origin ${BRANCH}`, dir); // the branch is rebuilt from main each run
  writeFileSync(join(dir, '..', 'pr-body.md'), body);
  const open = sh(`gh pr list --head ${BRANCH} --state open --json number --jq ".[0].number"`);
  if (open) sh(`gh pr edit ${open} --body-file ../pr-body.md`, dir);
  else sh(`gh pr create --base main --head ${BRANCH} --title "Livy drafts: review and merge to publish" --body-file ../pr-body.md`, dir);
}

function saveState(state: State, seen: Set<string>) {
  const next: State = { seen: [...seen].slice(-3000), titles: state.titles, extras: state.extras, lastRun: new Date().toISOString() };
  if (DRY) return;
  const strip = (x: State) => JSON.stringify({ ...x, lastRun: undefined });
  const unchanged = existsSync(STATE_FILE) && strip(readJson<State>(STATE_FILE, { seen: [], titles: {} })) === strip(next);
  if (unchanged) return; // avoid a commit every 15 minutes when nothing is new
  writeJson(STATE_FILE, next);
  try {
    sh('git add watcher/state.json');
    sh('git commit -m "Watcher: remember seen items [skip ci]"');
  } catch {
    return; // nothing to commit
  }
  // main often moves on during a run (numbers job, your edits): replay this commit on top, then push.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      sh('git pull --rebase origin main');
      sh('git push origin HEAD:main');
      return;
    } catch (e) {
      if (attempt === 2) throw new Error(`Could not save watcher/state.json: ${String(e)}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
