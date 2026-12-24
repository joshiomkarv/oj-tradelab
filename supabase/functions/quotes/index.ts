// OJ TradeLab live quotes: Supabase Edge Function "quotes".
//
// Security
// - Only signed-in users that pass the server allow-list (public.is_allowed()) get prices.
//   The caller's own session token is checked against Supabase Auth and the RPC, so the
//   function cannot be used as an open proxy. Deploy with JWT verification off
//   (--no-verify-jwt): this code does the verification itself.
// - Yahoo Finance needs no API key, so there are no provider credentials anywhere.
//
// Sources
// - Yahoo Finance for both markets: US tickers as-is (BRK.B -> BRK-B),
//   India (NSE) as SYMBOL.NS (BSE: enter SYMBOL.BO).
//
// Request:  POST { market: "IN" | "US", symbols: ["TCS", ...] }   (max 40 symbols)
// Response: { quotes: [{ symbol, price, previousClose, at, currency, state, source }],
//             errors: [{ symbol, message }] }
//
// One file on purpose: it can be pasted into the Supabase dashboard editor, and the
// exported createHandler is unit-tested in Node (tests/quotes-function.test.mjs).

type Market = 'IN' | 'US';
export type Quote = { symbol: string; price: number; previousClose: number | null; at: string; currency: string; state: 'open' | 'closed' | 'unknown'; source: string };
type Env = { get(name: string): string | undefined };
type Deps = { fetch: typeof fetch; env: Env; now?: () => number };

const MAX_SYMBOLS = 40;
const QUOTE_CACHE_MS = 15_000;
const AUTH_CACHE_MS = 60_000;
const CURRENCY: Record<Market, string> = { IN: 'INR', US: 'USD' };
const SYMBOL = /^[A-Z0-9][A-Z0-9.&_-]{0,29}$/;
const DEFAULT_ORIGINS = 'https://joshiomkarv.github.io,http://localhost:8080,http://127.0.0.1:8080';
const UA = 'Mozilla/5.0 (compatible; OJTradeLab/2.5; +https://github.com/joshiomkarv/oj-tradelab)';

const round2 = (n: number) => Math.round(n * 100) / 100;
const positive = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? round2(n) : null);

export function yahooSymbol(market: Market, symbol: string) {
  if (market === 'IN') return symbol.includes('.') ? symbol : symbol + '.NS';
  return symbol.replace(/\./g, '-'); // BRK.B -> BRK-B
}

class QuoteError extends Error {}

async function fromYahoo(f: typeof fetch, market: Market, symbol: string, now: number): Promise<Quote> {
  const res = await f('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(yahooSymbol(market, symbol)) + '?range=1d&interval=1d', { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  let data: any = null;
  try { data = await res.json(); } catch { /* non-JSON error page */ }
  const meta = data?.chart?.result?.[0]?.meta;
  if (!res.ok || !meta) throw new QuoteError(res.status === 404 || data?.chart?.error ? 'Symbol not found' : 'Yahoo Finance unavailable (' + res.status + ')');
  const price = positive(meta.regularMarketPrice);
  if (!price) throw new QuoteError('No price available');
  if (meta.currency !== CURRENCY[market]) throw new QuoteError('Not a ' + (market === 'IN' ? 'NSE' : 'US') + ' listing (' + (meta.currency || 'unknown currency') + ')');
  const period = meta.currentTradingPeriod?.regular, t = now / 1000;
  const state = period && Number.isFinite(period.start) ? (t >= period.start && t < period.end ? 'open' : 'closed') : 'unknown';
  const at = Number.isFinite(meta.regularMarketTime) ? new Date(meta.regularMarketTime * 1000).toISOString() : new Date(now).toISOString();
  return { symbol, price, previousClose: positive(meta.chartPreviousClose ?? meta.previousClose), at, currency: meta.currency, state, source: 'yahoo' };
}

export function createHandler({ fetch: f, env, now = () => Date.now() }: Deps) {
  const quoteCache = new Map<string, { q: Quote; exp: number }>();
  const authCache = new Map<string, { ok: boolean; status: number; message: string; exp: number }>();
  const origins = new Set((env.get('ALLOWED_ORIGINS') || DEFAULT_ORIGINS).split(',').map(s => s.trim()).filter(Boolean));

  function cors(origin: string | null): Record<string, string> {
    if (!origin || !origins.has(origin)) return {};
    return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
  }
  const json = (status: number, body: unknown, origin: string | null) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors(origin) } });

  // The caller must be a real Supabase user AND on the allow-list.
  async function authorize(token: string, apikey: string) {
    const hit = authCache.get(token);
    if (hit && hit.exp > now()) return hit;
    const base = (env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
    if (!base) return { ok: false, status: 500, message: 'SUPABASE_URL is not configured', exp: 0 };
    const headers = { apikey, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    let result;
    const user = await f(base + '/auth/v1/user', { headers });
    if (!user.ok) result = { ok: false, status: 401, message: 'Sign in again to get live prices.' };
    else {
      const allowed = await f(base + '/rest/v1/rpc/is_allowed', { method: 'POST', headers, body: '{}' });
      const value = allowed.ok ? await allowed.json() : null;
      result = value === true ? { ok: true, status: 200, message: '' } : { ok: false, status: 403, message: 'This account is not authorized for live prices.' };
    }
    const entry = { ...result, exp: now() + AUTH_CACHE_MS };
    authCache.set(token, entry);
    return entry;
  }

  async function quote(market: Market, symbol: string): Promise<Quote> {
    const key = market + ':' + symbol, hit = quoteCache.get(key);
    if (hit && hit.exp > now()) return hit.q;
    const q = await fromYahoo(f, market, symbol, now());
    quoteCache.set(key, { q, exp: now() + QUOTE_CACHE_MS });
    return q;
  }

  return async function handle(req: Request): Promise<Response> {
    const origin = req.headers.get('origin');
    if (origin && !origins.has(origin)) return json(403, { error: 'Origin not allowed' }, null);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (req.method !== 'POST') return json(405, { error: 'Use POST' }, origin);

    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const apikey = req.headers.get('apikey') || '';
    if (!token || !apikey) return json(401, { error: 'Sign in to get live prices.' }, origin);
    let auth;
    try { auth = await authorize(token, apikey); }
    catch { return json(502, { error: 'Could not verify your session. Try again.' }, origin); }
    if (!auth.ok) return json(auth.status, { error: auth.message }, origin);

    let body: any;
    try { body = await req.json(); } catch { return json(400, { error: 'Invalid JSON body' }, origin); }
    const market = body?.market;
    if (market !== 'IN' && market !== 'US') return json(400, { error: 'market must be "IN" or "US"' }, origin);
    if (!Array.isArray(body.symbols) || !body.symbols.length) return json(400, { error: 'symbols must be a non-empty list' }, origin);
    const symbols = [...new Set(body.symbols.map((s: unknown) => String(s).trim().toUpperCase()))] as string[];
    if (symbols.length > MAX_SYMBOLS) return json(400, { error: 'At most ' + MAX_SYMBOLS + ' symbols per request' }, origin);
    const bad = symbols.find(s => !SYMBOL.test(s));
    if (bad) return json(400, { error: 'Invalid symbol: ' + bad.slice(0, 30) }, origin);

    const quotes: Quote[] = [], errors: { symbol: string; message: string }[] = [];
    for (let i = 0; i < symbols.length; i += 8) { // at most 8 upstream requests at a time
      await Promise.all(symbols.slice(i, i + 8).map(async s => {
        try { quotes.push(await quote(market, s)); }
        catch (e) { errors.push({ symbol: s, message: e instanceof QuoteError ? e.message : 'Price source unavailable' }); }
      }));
    }
    return json(200, { quotes, errors }, origin);
  };
}

const D = (globalThis as any).Deno;
if (D?.serve) D.serve(createHandler({ fetch, env: D.env }));
