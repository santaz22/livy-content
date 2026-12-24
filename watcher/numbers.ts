/**
 * Livy numbers job. Runs once a day on GitHub Actions (see .github/workflows/numbers.yml).
 *
 * Official numbers (no AI, published straight away if they pass the checks):
 *   - Day in office
 *   - Executive orders: this term and the same day of past terms (Federal Register API)
 *   - Bills signed into law, same day of each term (Congress.gov API)
 *   - Unemployment and inflation (BLS API), gas price (EIA API)
 *
 * Opinion (Claude web search, goes to a pull request for you to check):
 *   - Approval: the 5 highest-rated pollsters (watcher/pollster-ratings.json) with a
 *     national poll in the last 7 days.
 *
 * Every number has a sanity check. If a check fails, that number is left as it was and
 * the reason is printed in the run log (and in the pull request, for polls).
 *
 * Flags: --dry  use watcher/fixtures/numbers.json instead of the internet; print, don't write.
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { askClaudeJson, hostOf, sameUrl } from './claude';
import type { Comparison, Content } from './schema';
import { linkWorks } from './sources';
import { validateContent } from './validate';

const DRY = process.argv.includes('--dry');
const ROOT = process.cwd();
const CONTENT = join(ROOT, 'docs/content.json');
const FIXTURES = DRY ? JSON.parse(readFileSync(join(ROOT, 'watcher/fixtures/numbers.json'), 'utf8')) : null;
const UA = { 'User-Agent': 'LivyNumbers/1.0 (+https://github.com/santaz22/livy-content)' };
const POLLS_BRANCH = 'numbers/polls';

const sh = (cmd: string, cwd = ROOT) => execSync(cmd, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const today = DRY ? FIXTURES.today : new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const report: string[] = [];
const skip = (what: string, why: string) => report.push(`✗ ${what}: ${why}`);
const ok = (what: string) => report.push(`✓ ${what}`);

// ---------- dates ----------
const DAY = 86400000;
const toDate = (s: string) => new Date(`${s}T12:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Day 1 is inauguration day. */
export const dayOfTerm = (start: string, on: string) => Math.floor((toDate(on).getTime() - toDate(start).getTime()) / DAY) + 1;
export const dateOfDay = (start: string, day: number) => iso(new Date(toDate(start).getTime() + (day - 1) * DAY));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const nice = (s: string) => {
  const d = toDate(s);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
};

/** The terms Livy compares against. Federal Register slugs; Congresses that fall in each term. */
const TERMS = [
  { id: 'trump-2', fr: 'donald-trump', start: '2025-01-20', congresses: [119, 120] },
  { id: 'biden', fr: 'joe-biden', start: '2021-01-20', congresses: [117, 118] },
  { id: 'trump-1', fr: 'donald-trump', start: '2017-01-20', congresses: [115, 116] },
  { id: 'obama', fr: 'barack-obama', start: '2009-01-20', congresses: [111, 112] },
];

// ---------- fetching (fixtures in --dry) ----------
async function getJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, headers: { ...UA, ...(init?.headers ?? {}) } });
  if (!res.ok) throw new Error(`${res.status} for ${url.replace(/api_key=[^&]+|registrationkey=[^&]+/g, 'KEY')}`);
  return res.json();
}

/** Executive orders signed between two dates (inclusive). */
async function eoCount(president: string, from: string, to: string): Promise<number> {
  if (DRY) return FIXTURES.eo[`${president}:${from}:${to}`] ?? FIXTURES.eo[`${president}:${to}`];
  const qs = [
    'conditions[type][]=PRESDOCU',
    'conditions[presidential_document_type][]=executive_order',
    `conditions[president]=${president}`,
    `conditions[signing_date][gte]=${from}`,
    `conditions[signing_date][lte]=${to}`,
    'per_page=1',
    'fields[]=executive_order_number',
  ].join('&');
  const data = await getJson(`https://www.federalregister.gov/api/v1/documents.json?${qs}`);
  return Number(data.count);
}

/** First and newest EO numbers this term. */
async function eoRange(president: string, from: string): Promise<{ first: number; latest: number; latestDate: string }> {
  if (DRY) return FIXTURES.eoRange;
  const base = [
    'conditions[type][]=PRESDOCU',
    'conditions[presidential_document_type][]=executive_order',
    `conditions[president]=${president}`,
    `conditions[signing_date][gte]=${from}`,
    'per_page=1',
    'fields[]=executive_order_number',
    'fields[]=signing_date',
  ].join('&');
  const first = await getJson(`https://www.federalregister.gov/api/v1/documents.json?${base}&order=oldest`);
  const latest = await getJson(`https://www.federalregister.gov/api/v1/documents.json?${base}&order=newest`);
  return { first: first.results[0].executive_order_number, latest: latest.results[0].executive_order_number, latestDate: latest.results[0].signing_date };
}

/** Public laws in a Congress with the date each became law (from its latest action). */
async function lawsIn(congress: number): Promise<string[]> {
  if (DRY) return FIXTURES.laws[String(congress)] ?? [];
  const key = process.env.CONGRESS_API_KEY;
  if (!key) throw new Error('CONGRESS_API_KEY is not set');
  const dates: string[] = [];
  for (let offset = 0; offset < 2000; offset += 250) {
    const data = await getJson(`https://api.congress.gov/v3/law/${congress}/pub?format=json&limit=250&offset=${offset}&api_key=${key}`);
    const bills: any[] = data.bills ?? [];
    for (const b of bills) {
      const text: string = b.latestAction?.text ?? '';
      // Only count when the latest action is the law itself, so the date is the day it became law.
      if (/became public law/i.test(text) && b.latestAction?.actionDate) dates.push(b.latestAction.actionDate);
      else if (b.laws?.length && b.latestAction?.actionDate) dates.push(b.latestAction.actionDate);
    }
    if (bills.length < 250) break;
  }
  return dates;
}

async function bls(series: string[]): Promise<Record<string, { year: string; period: string; value: number }[]>> {
  if (DRY) return FIXTURES.bls;
  const key = process.env.BLS_API_KEY;
  const year = Number(today.slice(0, 4));
  const data = await getJson('https://api.bls.gov/publicAPI/v2/timeseries/data/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seriesid: series, startyear: String(year - 2), endyear: String(year), ...(key ? { registrationkey: key } : {}) }),
  });
  if (data.status !== 'REQUEST_SUCCEEDED') throw new Error(`BLS: ${data.status} ${(data.message ?? []).join(' ')}`);
  const out: Record<string, { year: string; period: string; value: number }[]> = {};
  for (const s of data.Results.series) out[s.seriesID] = s.data.filter((d: any) => /^M(0[1-9]|1[0-2])$/.test(d.period)).map((d: any) => ({ year: d.year, period: d.period, value: Number(d.value) }));
  return out;
}

async function eiaGas(): Promise<{ period: string; value: number }> {
  if (DRY) return FIXTURES.eia;
  const key = process.env.EIA_API_KEY;
  if (!key) throw new Error('EIA_API_KEY is not set');
  const qs = ['frequency=weekly', 'data[0]=value', 'facets[series][]=EMM_EPMR_PTE_NUS_DPG', 'sort[0][column]=period', 'sort[0][direction]=desc', 'length=1', `api_key=${key}`].join('&');
  const data = await getJson(`https://api.eia.gov/v2/petroleum/pri/gnd/data/?${qs}`);
  const row = data.response?.data?.[0];
  if (!row) throw new Error('EIA: no data');
  return { period: row.period, value: Number(row.value) };
}

// ---------- updates ----------
const cmp = (c: Content, id: string) => c.stats.comparisons.find((x) => x.id === id) as Comparison | undefined;

function setDay(c: Content, day: number) {
  if (c.stats.day === day) return;
  if (day < c.stats.day || day - c.stats.day > 40) return skip('Day in office', `would go from ${c.stats.day} to ${day}`);
  c.stats.day = day;
  ok(`Day in office: ${day}`);
}

async function updateEos(c: Content, day: number) {
  const comp = cmp(c, 'eos-same-day');
  const tile = c.stats.tiles.find((t) => t.id === 'eos');
  if (!comp || !tile) return;
  const values: Record<string, number> = {};
  const pace: Record<string, [number, number][]> = {};
  for (const t of TERMS) {
    const end = dateOfDay(t.start, day);
    const firstYearEnd = `${t.start.slice(0, 4)}-12-31`;
    values[t.id] = await eoCount(t.fr, t.start, end);
    const mid = dayOfTerm(t.start, firstYearEnd);
    pace[t.id] = day > mid ? [[0, 0], [mid, await eoCount(t.fr, t.start, firstYearEnd)], [day, values[t.id]]] : [[0, 0], [day, values[t.id]]];
  }
  // Checks: counts never go down as days pass, and never jump by more than 40 in a day's run.
  for (const row of comp.rows) {
    const next = values[row.id];
    if (!Number.isFinite(next)) return skip('Executive orders', `no count for ${row.name}`);
    if (row.value != null && (next < row.value - 1 || next - row.value > 40)) return skip('Executive orders', `${row.name} would go from ${row.value} to ${next}`);
  }
  for (const row of comp.rows) {
    row.value = values[row.id];
    row.years = `Day ${day}`;
  }
  comp.pace = comp.rows.map((r) => ({ id: r.id, points: pace[r.id] }));
  comp.rows.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  comp.note = `Counted by signing date, through day ${day} of each term (${nice(dateOfDay('2025-01-20', day)).replace(/, \d{4}$/, '')} of the ${day > 365 ? 'second' : 'first'} year). Day ${dayOfTerm('2025-01-20', '2025-12-31')} is December 31 of the first year.`;

  const range = await eoRange('donald-trump', '2025-01-20');
  const byYear: string[] = [];
  for (let y = 2025; y <= Number(today.slice(0, 4)); y++) byYear.push(`${await eoCount('donald-trump', y === 2025 ? '2025-01-20' : `${y}-01-01`, `${y}-12-31`)} in ${y}`);
  tile.value = String(values['trump-2']);
  tile.sub = `This term: EO ${range.first} (Jan 20, 2025) to EO ${range.latest} (${nice(range.latestDate)}). ${byYear.join(', ')}.`;
  ok(`Executive orders: ${comp.rows.map((r) => `${r.name} ${r.value}`).join(', ')}`);
}

async function updateBills(c: Content, day: number) {
  const comp = cmp(c, 'bills-same-day');
  if (!comp) return;
  const overrides = (id: string) => Number((cmp(c, 'vetoes-same-day')?.rows.find((r) => r.id === id)?.extra ?? '').match(/(\d+) overridden/)?.[1] ?? 0);
  const values: Record<string, number> = {};
  for (const t of TERMS) {
    const end = dateOfDay(t.start, day);
    let n = 0;
    for (const congress of t.congresses) {
      if (congress > 119 && t.id === 'trump-2' && end < '2027-01-03') continue; // the 120th Congress hasn't started
      try {
        n += (await lawsIn(congress)).filter((d) => d >= t.start && d <= end).length;
      } catch (e) {
        if (congress === t.congresses[0]) throw e;
      }
    }
    values[t.id] = n - overrides(t.id); // a law passed over a veto was not signed
  }
  for (const row of comp.rows) {
    const next = values[row.id];
    if (!Number.isFinite(next) || next < 0 || next > 1500) return skip('Bills signed', `${row.name} came back as ${next}`);
    if (row.value != null && (next < row.value - 2 || next - row.value > 60)) return skip('Bills signed', `${row.name} would go from ${row.value} to ${next}`);
  }
  for (const row of comp.rows) {
    row.value = values[row.id];
    row.years = `Day ${day}`;
  }
  comp.rows.sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  comp.status = 'ready';
  comp.note = `Bills and joint resolutions that became public law, through day ${day} of each term. Laws passed over a veto are not counted, because the President did not sign them.`;
  ok(`Bills signed: ${comp.rows.map((r) => `${r.name} ${r.value}`).join(', ')}`);
}

async function updateEconomy(c: Content) {
  const rows = c.profile.country;
  const data = await bls(['LNS14000000', 'CUUR0000SA0']);
  const month = (d: { year: string; period: string }) => `${FULL_MONTHS[Number(d.period.slice(1)) - 1]} ${d.year}`;

  const un = data.LNS14000000?.[0];
  const unRow = rows.find((r) => r.id === 'unemployment');
  if (!un || !unRow) skip('Unemployment', 'no BLS data');
  else if (un.value < 2 || un.value > 15) skip('Unemployment', `BLS returned ${un.value}%`);
  else if (unRow.now !== `${un.value.toFixed(1)}%` || unRow.nowNote !== month(un)) {
    unRow.now = `${un.value.toFixed(1)}%`;
    unRow.nowNote = month(un);
    unRow.source = { name: 'Bureau of Labor Statistics', url: 'https://www.bls.gov/news.release/empsit.nr0.htm', tier: 1 };
    ok(`Unemployment: ${unRow.now} (${unRow.nowNote})`);
  } else ok(`Unemployment: ${unRow.now} (${unRow.nowNote}), no new release`);

  // Inflation = change in CPI-U over the last 12 months, the headline BLS figure.
  const cpi = data.CUUR0000SA0 ?? [];
  const latest = cpi[0];
  const yearAgo = latest && cpi.find((d) => d.period === latest.period && Number(d.year) === Number(latest.year) - 1);
  const infRow = rows.find((r) => r.id === 'inflation');
  if (!latest || !yearAgo || !infRow) skip('Inflation', 'not enough CPI data');
  else {
    const pct = ((latest.value / yearAgo.value - 1) * 100).toFixed(1);
    if (Math.abs(Number(pct)) > 15) skip('Inflation', `computed ${pct}%`);
    else if (infRow.now !== `${pct}%` || infRow.nowNote !== month(latest)) {
      infRow.now = `${pct}%`;
      infRow.nowNote = month(latest);
      infRow.source = { name: 'Bureau of Labor Statistics', url: 'https://www.bls.gov/news.release/cpi.nr0.htm', tier: 1 };
      ok(`Inflation: ${infRow.now} (${infRow.nowNote})`);
    } else ok(`Inflation: ${infRow.now} (${infRow.nowNote}), no new release`);
  }

  const gas = await eiaGas();
  const gasRow = rows.find((r) => r.id === 'gas');
  if (!gasRow) return;
  if (!(gas.value > 1.5 && gas.value < 8)) return skip('Gas', `EIA returned $${gas.value}`);
  const now = `$${gas.value.toFixed(2)}`;
  const note = `Week of ${nice(gas.period)}`;
  if (gasRow.now !== now || gasRow.nowNote !== note) {
    gasRow.now = now;
    gasRow.nowNote = note;
    gasRow.source = { name: 'Energy Information Administration', url: 'https://www.eia.gov/petroleum/gasdiesel/', tier: 1 };
    ok(`Gas: ${now} (${note})`);
  }
}

// ---------- polls (opinion, reviewed by a person) ----------
interface FoundPoll { pollster: string; dates: string; endDate: string; sample: string; approve: number; disapprove: number; url: string }
const RATINGS = JSON.parse(readFileSync(join(ROOT, 'watcher/pollster-ratings.json'), 'utf8'));

const POLL_PROMPT = `You find national polls of approval of the U.S. President's job performance.
Search the web for national polls of Donald Trump's job approval whose fieldwork ENDED in the date window given, from the pollsters listed.
Rules:
- Only polls of all adults, registered voters or likely voters nationwide. No state polls, no polls about one issue.
- Copy the approve and disapprove numbers exactly as the pollster or the outlet that paid for the poll reports them.
- "url" must be a page you opened in this search that shows the numbers: the pollster's release or the sponsor's article.
- If a pollster has several polls in the window, give only the newest.
- If you can't find a poll for a pollster, leave it out. Never estimate.
Return only JSON: [{"pollster": "name as on the list", "dates": "Dec 15-18", "endDate": "YYYY-MM-DD", "sample": "1,200 RV", "approve": 44, "disapprove": 53, "url": "https://..."}]`;

export function pickPolls(found: FoundPoll[], searched: string[], on: string) {
  const windowStart = iso(new Date(toDate(on).getTime() - 6 * DAY));
  const rejected: string[] = [];
  const byRank: (FoundPoll & { rank: number; name: string })[] = [];
  for (const p of found) {
    const rank = RATINGS.pollsters.findIndex((r: any) => r.names.some((n: string) => n.toLowerCase() === p.pollster.toLowerCase()) || r.name.toLowerCase() === p.pollster.toLowerCase());
    const why =
      rank < 0 ? 'not on the ratings list'
      : !(p.endDate >= windowStart && p.endDate <= on) ? `ended ${p.endDate}, outside ${windowStart} to ${on}`
      : !(p.approve > 15 && p.approve < 85 && p.disapprove > 15 && p.disapprove < 85 && p.approve + p.disapprove <= 101) ? `numbers look wrong (${p.approve}/${p.disapprove})`
      : !searched.some((u) => sameUrl(u, p.url)) ? 'link was not in the search results'
      : '';
    if (why) rejected.push(`${p.pollster}: ${why}`);
    else if (!byRank.some((x) => x.rank === rank)) byRank.push({ ...p, rank, name: RATINGS.pollsters[rank].name });
  }
  const picked = byRank.sort((a, b) => a.rank - b.rank).slice(0, 5);
  return { picked, rejected };
}

async function proposePolls(c: Content): Promise<string[]> {
  const windowStart = iso(new Date(toDate(today).getTime() - 6 * DAY));
  let found: FoundPoll[];
  let searched: string[];
  if (DRY) ({ found, searched } = FIXTURES.polls);
  else {
    const list = RATINGS.pollsters.map((p: any) => `- ${p.name} (also written: ${p.names.join(', ')})`).join('\n');
    const res = await askClaudeJson<FoundPoll[]>(POLL_PROMPT, `Date window: ${windowStart} to ${today}.\nPollsters, highest rated first:\n${list}`, { webSearch: { maxUses: 10 } });
    found = res.data;
    searched = res.searchedUrls;
  }
  const { picked, rejected } = pickPolls(found, searched, today);
  for (const p of picked) if (!DRY && !(await linkWorks(p.url))) rejected.push(`${p.name}: link did not open from the job (kept, check it)`);
  if (picked.length < 3) {
    skip('Approval', `only ${picked.length} qualifying polls in the last 7 days (need at least 3)`);
    return rejected;
  }
  const avg = (k: 'approve' | 'disapprove') => Math.round((picked.reduce((s, p) => s + p[k], 0) / picked.length) * 10) / 10;
  c.profile.approval = {
    status: 'ready',
    approve: avg('approve'),
    disapprove: avg('disapprove'),
    asOf: today,
    polls: picked.map((p) => ({ pollster: p.name, dates: p.dates, sample: p.sample, approve: p.approve, url: p.url })),
  };
  ok(`Approval: ${avg('approve')}% approve, ${avg('disapprove')}% disapprove, from ${picked.map((p) => p.name).join(', ')}`);
  return rejected;
}

// ---------- main ----------
async function step(name: string, fn: () => unknown) {
  try {
    await fn();
  } catch (e) {
    skip(name, String(e instanceof Error ? e.message : e));
  }
}

async function main() {
  const content: Content = JSON.parse(readFileSync(CONTENT, 'utf8'));
  const before = JSON.stringify(content);
  const day = dayOfTerm(content.profile.termStart, today);

  setDay(content, day);
  await step('Executive orders', () => updateEos(content, day));
  await step('Bills signed', () => updateBills(content, day));
  await step('Economy', () => updateEconomy(content));

  const changed = JSON.stringify(content) !== before;
  if (changed) {
    content.stats.asOf = today;
    content.updatedAt = new Date().toISOString();
    const problems = validateContent(content);
    if (problems.length) {
      skip('Publish', `content would fail the checks: ${problems.join('; ')}`);
      return finish();
    }
    if (DRY) console.log(JSON.stringify({ day: content.stats.day, tiles: content.stats.tiles, country: content.profile.country }, null, 2));
    else {
      writeFileSync(CONTENT, JSON.stringify(content, null, 2) + '\n');
      sh('git add docs/content.json');
      sh(`git commit -m "Numbers ${today}"`);
      sh('git push origin HEAD:main');
    }
  }

  // Polls go to their own pull request, built on the content just published.
  let rejected: string[] = [];
  const pollContent: Content = JSON.parse(JSON.stringify(content));
  const prevApproval = JSON.stringify(pollContent.profile.approval);
  await step('Approval', async () => {
    rejected = await proposePolls(pollContent);
  });
  if (JSON.stringify(pollContent.profile.approval) !== prevApproval && validateContent(pollContent).length === 0) openPollsPr(pollContent, rejected);
  finish();
}

function openPollsPr(c: Content, rejected: string[]) {
  const a = c.profile.approval;
  if (a.status !== 'ready') return;
  const body = [
    `Approval average for **${a.asOf}**: **${a.approve}% approve, ${a.disapprove}% disapprove.** Merge to publish it in the app.`,
    '',
    'Rule: the 5 highest-rated pollsters on `watcher/pollster-ratings.json` (Silver Bulletin ratings) with a national poll that ended in the last 7 days. Open each link and check the numbers before merging.',
    '',
    '| Pollster | Dates | Sample | Approve | Link |',
    '|---|---|---|---|---|',
    ...a.polls.map((p) => `| ${p.pollster} | ${p.dates} | ${p.sample} | ${p.approve}% | [source](${p.url}) |`),
    ...(rejected.length ? ['', '<details><summary>Not used</summary>', '', ...rejected.map((r) => `- ${r}`), '', '</details>'] : []),
  ].join('\n');
  if (DRY) {
    console.log('\n----- POLLS PULL REQUEST (dry run) -----\n\n' + body);
    return;
  }
  sh(`git checkout -B ${POLLS_BRANCH}`);
  writeFileSync(CONTENT, JSON.stringify(c, null, 2) + '\n');
  sh('git add docs/content.json');
  sh(`git commit -m "Approval average ${today}"`);
  sh(`git push --force origin ${POLLS_BRANCH}`);
  writeFileSync(join(ROOT, '..', 'polls-body.md'), body);
  const open = sh(`gh pr list --head ${POLLS_BRANCH} --state open --json number --jq ".[0].number"`);
  if (open) sh(`gh pr edit ${open} --body-file ../polls-body.md`);
  else sh(`gh pr create --base main --head ${POLLS_BRANCH} --title "Approval average: check and merge" --body-file ../polls-body.md`);
  sh('git checkout main');
}

function finish() {
  console.log(`\nNumbers job ${today}\n` + (report.length ? report.join('\n') : 'Nothing changed.'));
  if (!DRY && process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `## Numbers ${today}\n\n${report.map((r) => `- ${r}`).join('\n')}\n`, { flag: 'a' });
}

if (!existsSync(CONTENT)) throw new Error('Run from the livy-content folder');
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
