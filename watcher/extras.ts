/**
 * Story extras for a new card: the White House photo, how outlets covered it, and what each side says.
 * Rules (from the Livy rulebook):
 *   - Photo: only the photo the White House put on the action's own page. Never a generic share card.
 *   - Coverage: only outlets in watcher/outlets.json. The lean comes from that file, never from Claude.
 *     Headlines are copied exactly and every link must be one that web search actually returned.
 *   - Sides: quotes from named people, each with the page it came from. Marked for you to check in the pull request.
 * If anything fails, the card is still drafted without the extras.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { askClaudeJson, hostOf, sameUrl } from './claude';
import type { FactCard, Lean, Picture } from './schema';

interface Outlet { name: string; domains: string[]; rating: string; lean: Lean; checked: string | null }
const OUTLETS: Outlet[] = JSON.parse(readFileSync(fileURLToPath(new URL('./outlets.json', import.meta.url)), 'utf8')).outlets;
const OFFICIAL = ['whitehouse.gov', 'house.gov', 'senate.gov', 'congress.gov'];
const UA = { 'User-Agent': 'LivyWatcher/1.0 (+https://github.com/santaz22/livy-content)' };

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, '’').replace(/&#8216;|&lsquo;/g, '‘').replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'");
const isGenericShareCard = (url: string) => /WH47-Social-Share|social-share|share-card|default-og|og-default|logo|seal|favicon|placeholder|default[-_]image/i.test(url);

const OFFICIAL_HOST = (host: string) => /(^|\.)(gov|mil)$/.test(host);
const CREDITS: Record<string, string> = {
  'whitehouse.gov': 'The White House', 'usda.gov': 'USDA', 'state.gov': 'State Department', 'defense.gov': 'Department of Defense',
  'war.gov': 'Department of War', 'treasury.gov': 'U.S. Treasury', 'commerce.gov': 'Department of Commerce', 'energy.gov': 'Department of Energy',
  'dhs.gov': 'Homeland Security', 'justice.gov': 'Department of Justice', 'hhs.gov': 'HHS', 'ed.gov': 'Department of Education',
  'transportation.gov': 'Department of Transportation', 'doi.gov': 'Department of the Interior', 'epa.gov': 'EPA', 'va.gov': 'Veterans Affairs',
  'dol.gov': 'Department of Labor', 'hud.gov': 'HUD', 'ustr.gov': 'USTR', 'house.gov': 'U.S. House', 'senate.gov': 'U.S. Senate',
};
const creditFor = (host: string) => CREDITS[Object.keys(CREDITS).find((d) => host === d || host.endsWith(`.${d}`)) ?? ''] ?? host;

/** og:image from an official page, if it is a real photo (not a logo or generic share card). */
export function photoFromHtml(html: string, pageUrl: string): Picture | undefined {
  const meta = (prop: string) => html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'))?.[1] ?? html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, 'i'))?.[1];
  const url = meta('og:image');
  if (!url || !url.startsWith('https://') || isGenericShareCard(url) || !OFFICIAL_HOST(hostOf(url)) || !OFFICIAL_HOST(hostOf(pageUrl))) return undefined;
  const alt = decode(meta('og:image:alt') ?? '').trim();
  return { url, credit: creditFor(hostOf(pageUrl)), alt: alt || decode(meta('og:title') ?? 'Official photo').replace(/\s*[–|-]\s*[^–|-]+$/, '') };
}

export async function officialPhoto(pageUrl: string): Promise<Picture | undefined> {
  if (!OFFICIAL_HOST(hostOf(pageUrl))) return undefined;
  try {
    const res = await fetch(pageUrl, { headers: UA });
    if (!res.ok) return undefined;
    return photoFromHtml(await res.text(), pageUrl);
  } catch {
    return undefined;
  }
}

const PHOTO_PROMPT = `You find official photos for a neutral civics app.
Use web search to find up to 4 pages on official U.S. government websites (.gov or .mil) that have a photo of THIS action or the event where it was signed or announced: White House articles, fact sheets and photo galleries, or the press release of the agency in charge.
Only pages about this specific action. Give each page URL you opened.
Return only JSON: [{"url": "https://..."}]`;
const PHOTO_DOMAINS = ['whitehouse.gov', ...Object.keys(CREDITS).filter((d) => d !== 'whitehouse.gov')];

/**
 * A photo for an action card, best first:
 *   1. the photo on the action's own official page (or its other official sources)
 *   2. a photo from another official page about the same action, found by web search
 *   3. the official portrait
 * Returns how it was found, so the pull request can say what to check.
 */
export async function findPhoto(card: FactCard, portrait: Picture, opts: { search: boolean }): Promise<{ image: Picture; how: 'own page' | 'search' | 'portrait' }> {
  for (const s of [card.source, ...(card.moreSources ?? [])]) {
    const pic = await officialPhoto(s.url);
    if (pic) return { image: pic, how: 'own page' };
  }
  if (opts.search) {
    try {
      const { data, searchedUrls } = await askClaudeJson<{ url: string }[]>(PHOTO_PROMPT, `Action: ${card.headline}\n${card.what}\nDate: ${card.when}\nOfficial source: ${card.source.url}`, { webSearch: { maxUses: 4, allowedDomains: PHOTO_DOMAINS }, maxTokens: 800 });
      for (const p of Array.isArray(data) ? data : []) {
        if (!p?.url || !searchedUrls.some((u) => sameUrl(u, p.url))) continue;
        const pic = await officialPhoto(p.url);
        if (pic) return { image: pic, how: 'search' };
      }
    } catch {
      // fall through to the portrait
    }
  }
  return { image: portrait, how: 'portrait' };
}

const EXTRAS_PROMPT = `You collect news coverage and on-the-record reactions for a neutral civics app.
You get one presidential action. Use web search to find:
1. "coverage": articles about THIS action from the allowed news sites, at most one per outlet, up to 6. Copy each headline EXACTLY as published. Give the article URL you opened.
2. "sides": up to 2 short direct quotes from named people that show the main positions, e.g. the President's own words and a named member of Congress who opposes it. Copy the words EXACTLY, 25 words at most. "label" is 2-4 neutral words for the position ("Defending the veto", "Arguing for the override"). "speaker" is name and title, e.g. "Sen. Jane Doe (D-Ore.)". Give the URL of the page where the quote appears.
Never paraphrase inside a quote. Never use unnamed sources. If you can't find something, leave it out.
Return only JSON: {"coverage":[{"outlet":"","headline":"","url":""}],"sides":[{"label":"","quote":"","speaker":"","url":""}]}`;

interface Found {
  coverage?: { outlet: string; headline: string; url: string }[];
  sides?: { label: string; quote: string; speaker: string; url: string }[];
}

/** Keeps only what follows the rules. Exported for tests. */
export function checkExtras(found: Found, searched: string[]) {
  const dropped: string[] = [];
  const coverage: NonNullable<FactCard['coverage']> = [];
  for (const c of found.coverage ?? []) {
    const outlet = OUTLETS.find((o) => o.domains.some((d) => hostOf(c.url) === d || hostOf(c.url).endsWith(`.${d}`)));
    const why = !outlet ? `${hostOf(c.url)} is not on the outlets list` : !searched.some((u) => sameUrl(u, c.url)) ? 'link was not in the search results' : !c.headline?.trim() ? 'no headline' : coverage.some((x) => x.outlet === outlet.name) ? 'second article from the same outlet' : '';
    if (why || !outlet) dropped.push(`Coverage "${c.headline}" (${c.url}): ${why}`);
    else coverage.push({ outlet: outlet.name, lean: outlet.lean, headline: c.headline.trim(), url: c.url });
  }
  const sides: NonNullable<FactCard['sides']> = [];
  for (const s of (found.sides ?? []).slice(0, 2)) {
    const words = (s.quote ?? '').trim().split(/\s+/).length;
    const why = !searched.some((u) => sameUrl(u, s.url)) ? 'link was not in the search results' : !s.speaker?.trim() ? 'no named speaker' : words > 30 ? 'quote is too long' : !s.label?.trim() ? 'no label' : '';
    if (why) dropped.push(`Quote from ${s.speaker || '?'}: ${why}`);
    else sides.push({ label: s.label.trim(), quote: s.quote.trim().replace(/^["“]|["”]$/g, ''), speaker: s.speaker.trim(), url: s.url });
  }
  return { coverage, sides, dropped };
}

export async function coverageAndSides(card: FactCard) {
  const user = [
    `Action: ${card.headline}`,
    card.what,
    `Date: ${card.when}`,
    `Official source: ${card.source.url}`,
    '',
    `Allowed news sites: ${OUTLETS.map((o) => `${o.name} (${o.domains[0]})`).join(', ')}.`,
    'For quotes you may also use official .gov pages.',
  ].join('\n');
  const domains = [...new Set([...OUTLETS.flatMap((o) => o.domains), ...OFFICIAL])];
  const { data, searchedUrls } = await askClaudeJson<Found>(EXTRAS_PROMPT, user, { webSearch: { maxUses: 8, allowedDomains: domains }, maxTokens: 2500 });
  return checkExtras(data, searchedUrls);
}

/** Notes for the pull request so the editor knows what to check. */
export function extrasNote(card: FactCard, dropped: string[]) {
  const lines: string[] = [];
  if (card.image) lines.push(`**Photo:** [${card.image.credit}](${card.image.url}), alt text "${card.image.alt}". Check it shows this event.`);
  if (card.coverage?.length) lines.push('**Coverage** (lean from outlets.json): ' + card.coverage.map((c) => `[${c.outlet}](${c.url}) (${c.lean}) "${c.headline}"`).join(' · '));
  if (card.sides?.length) lines.push('**Each side** ⚠️ open each link and check the words are exact: ' + card.sides.map((s) => `${s.label}: “${s.quote}” ${s.speaker} [source](${s.url})`).join(' · '));
  if (dropped.length) lines.push('<details><summary>Left out by the checks</summary>\n\n' + dropped.map((d) => `- ${d}`).join('\n') + '\n</details>');
  return lines.join('\n\n');
}
