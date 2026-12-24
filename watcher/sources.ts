/**
 * Official sources the watcher checks every 15 minutes.
 * Nothing here calls Claude: it only finds new items. Claude is called
 * later, and only for items the watcher has never seen.
 */

export interface Item {
  /** Stable id used to remember what we've already seen. */
  key: string;
  source: 'federal-register' | 'white-house' | 'congress';
  type: string; // e.g. "executive_order", "proclamation", "Vetoed by President"
  title: string;
  date: string; // ISO date of the action
  url: string;
  /** Official text (trimmed) for Claude to read. */
  text?: string;
  meta?: Record<string, unknown>;
}

const UA = { 'User-Agent': 'LivyWatcher/1.0 (+https://github.com/santaz22/livy-content)' };
const MAX_TEXT = 14000;

export const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.json();
}

async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

function stripHtml(html: string) {
  return html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Federal Register: published presidential documents (EOs, proclamations, memoranda). Tier 1. */
export async function federalRegister(president = 'donald-trump'): Promise<Item[]> {
  const fields = ['document_number', 'title', 'presidential_document_type', 'executive_order_number', 'signing_date', 'publication_date', 'html_url', 'raw_text_url'];
  const qs = [
    'conditions[type][]=PRESDOCU',
    `conditions[president]=${president}`,
    'order=newest',
    'per_page=20',
    ...fields.map((f) => `fields[]=${f}`),
  ].join('&');
  const data = await getJson(`https://www.federalregister.gov/api/v1/documents.json?${qs}`);
  return (data.results ?? []).map((d: any) => ({
    key: `fr:${d.document_number}`,
    source: 'federal-register' as const,
    type: d.presidential_document_type ?? 'presidential_document',
    title: d.title,
    date: d.signing_date ?? d.publication_date,
    url: d.html_url,
    meta: { eo: d.executive_order_number, rawTextUrl: d.raw_text_url, published: d.publication_date },
  }));
}

/** White House presidential actions feed. Posted the same day, before the Federal Register. Tier 1. */
export async function whiteHouse(): Promise<Item[]> {
  const xml = await getText('https://www.whitehouse.gov/presidential-actions/feed/');
  const items: Item[] = [];
  for (const block of xml.split('<item>').slice(1)) {
    const pick = (tag: string) => (block.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`)) ?? [])[1]?.trim() ?? '';
    const link = pick('link');
    const title = pick('title').replace(/&#8217;/g, '’').replace(/&amp;/g, '&');
    const category = pick('category');
    if (!link || /nominations/i.test(title + category)) continue; // nominations are batched lists, not single actions
    items.push({
      key: `wh:${link}`,
      source: 'white-house',
      type: category || 'presidential action',
      title,
      date: new Date(pick('pubDate')).toISOString().slice(0, 10),
      url: link,
    });
  }
  return items;
}

const BILL_PATH: Record<string, string> = {
  HR: 'house-bill', S: 'senate-bill', HJRES: 'house-joint-resolution', SJRES: 'senate-joint-resolution',
  HCONRES: 'house-concurrent-resolution', SCONRES: 'senate-concurrent-resolution', HRES: 'house-resolution', SRES: 'senate-resolution',
};
const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;

/** Actions that involve the President. */
export const PRESIDENTIAL_ACTION = /presented to president|signed by president|became public law|vetoed by president|pocket vetoed|over (the )?(president's )?veto|veto message/i;

/** Congress.gov: bills that reached the President, were signed, vetoed or passed over a veto. Tier 1. */
export async function congress(apiKey: string): Promise<Item[]> {
  const data = await getJson(`https://api.congress.gov/v3/bill?format=json&sort=updateDate+desc&limit=100&api_key=${apiKey}`);
  const items: Item[] = [];
  for (const b of data.bills ?? []) {
    const action = b.latestAction?.text ?? '';
    if (!PRESIDENTIAL_ACTION.test(action)) continue;
    const type = String(b.type).toUpperCase();
    const label = `${type === 'HR' ? 'H.R.' : type === 'S' ? 'S.' : type} ${b.number}`;
    items.push({
      key: `congress:${b.congress}-${type}-${b.number}:${b.latestAction.actionDate}:${normTitle(action).slice(0, 40)}`,
      source: 'congress',
      type: action,
      title: `${label}: ${b.title}`,
      date: b.latestAction.actionDate,
      url: `https://www.congress.gov/bill/${ordinal(b.congress)}-congress/${BILL_PATH[type] ?? 'house-bill'}/${b.number}`,
      meta: { congress: b.congress, billType: type, number: b.number, action },
    });
  }
  return items;
}

/** Fetches the official text for an item, trimmed, so Claude drafts from the record itself. */
export async function attachText(item: Item): Promise<Item> {
  try {
    const raw = item.meta?.rawTextUrl as string | undefined;
    const text = raw ? await getText(raw) : stripHtml(await getText(item.url));
    return { ...item, text: text.slice(0, MAX_TEXT) };
  } catch (e) {
    return { ...item, text: undefined, meta: { ...item.meta, textError: String(e) } };
  }
}

/** Executive order count for the term, straight from the Federal Register. */
export async function executiveOrderCount(president = 'donald-trump', since = '2025-01-20') {
  const qs = [
    'conditions[presidential_document_type][]=executive_order',
    `conditions[president]=${president}`,
    `conditions[signing_date][gte]=${since}`,
    'order=executive_order_number',
    'per_page=1',
    'fields[]=executive_order_number',
    'fields[]=signing_date',
  ].join('&');
  const first = await getJson(`https://www.federalregister.gov/api/v1/documents.json?${qs}`);
  const latest = await getJson(`https://www.federalregister.gov/api/v1/documents.json?${qs.replace('order=executive_order_number', 'order=newest')}`);
  return {
    count: Number(first.count ?? 0),
    firstEo: first.results?.[0]?.executive_order_number as number | undefined,
    latestEo: latest.results?.[0]?.executive_order_number as number | undefined,
    latestDate: latest.results?.[0]?.signing_date as string | undefined,
  };
}

/** True if a source link opens. Used as a warning, not a blocker (some sites refuse robots). */
export async function linkWorks(url: string) {
  try {
    const res = await fetch(url, { method: 'GET', headers: UA, redirect: 'follow' });
    return res.status < 400;
  } catch {
    return false;
  }
}
