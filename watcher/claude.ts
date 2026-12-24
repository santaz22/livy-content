/**
 * Which Claude model to use: the ANTHROPIC_MODEL variable if set, otherwise the newest Sonnet
 * the API lists. So a retired model never stops the watcher.
 */
let cachedModel: string | undefined;
export async function claudeModel(apiKey: string): Promise<string> {
  if (process.env.ANTHROPIC_MODEL) return process.env.ANTHROPIC_MODEL;
  if (cachedModel) return cachedModel;
  const res = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' } });
  if (!res.ok) throw new Error(`Claude models list ${res.status}: ${await res.text()}`);
  const list: { id: string; created_at?: string }[] = (await res.json()).data ?? [];
  const sonnet = list.filter((m) => /sonnet/i.test(m.id)).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
  if (!sonnet) throw new Error('No Sonnet model listed by the API; set the ANTHROPIC_MODEL variable');
  cachedModel = sonnet.id;
  return cachedModel;
}

/** Small helper for Claude calls that may use web search. Returns the JSON the model wrote. */
export async function askClaudeJson<T>(system: string, user: string, opts: { webSearch?: { maxUses: number; allowedDomains?: string[] }; maxTokens?: number } = {}): Promise<{ data: T; searchedUrls: string[] }> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
  const model = await claudeModel(apiKey);
  const tools = opts.webSearch
    ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: opts.webSearch.maxUses, ...(opts.webSearch.allowedDomains ? { allowed_domains: opts.webSearch.allowedDomains } : {}) }]
    : undefined;
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: opts.maxTokens ?? 3000, system, messages: [{ role: 'user', content: user }], ...(tools ? { tools } : {}) }),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);
  const body: any = await res.json();
  const blocks: any[] = body.content ?? [];
  // URLs that web search actually returned. Anything Claude cites must be one of these.
  const searchedUrls = blocks
    .filter((b) => b.type === 'web_search_tool_result' && Array.isArray(b.content))
    .flatMap((b) => b.content.map((r: any) => r.url).filter(Boolean));
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const start = text.search(/[[{]/);
  const end = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (start < 0 || end < start) throw new Error('Claude did not return JSON');
  return { data: JSON.parse(text.slice(start, end + 1)) as T, searchedUrls };
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export const sameUrl = (a: string, b: string) => a.replace(/[?#].*$/, '').replace(/\/$/, '') === b.replace(/[?#].*$/, '').replace(/\/$/, '');
