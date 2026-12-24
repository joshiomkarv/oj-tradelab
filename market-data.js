// Market-data service: one interface for every price source, per market.
//
// The app only consumes validated quotes:
//   { symbol, price, at, source, previousClose, state }   (state: open | closed | unknown)
// Live prices come from the Supabase Edge Function "quotes" (supabase/functions/quotes),
// which keeps any provider credentials as Supabase secrets (Yahoo Finance needs none).
// Never put market-data API keys or tokens in frontend code.

export const manualProvider = Object.freeze({
 id: 'manual', label: 'Manual entry', live: false,
 async quotes() { return { quotes: [], errors: [] }; }
});

export class MarketDataError extends Error {
 constructor(message, status) { super(message); this.name = 'MarketDataError'; this.status = status; }
}

// Backend-function provider. Contract:
//   POST <url>  body: { market: 'IN' | 'US', symbols: ['TCS', ...] }
//   200 -> { quotes: [{ symbol, price, at, previousClose?, state?, source? }], errors?: [{ symbol, message }] }
export function edgeFunctionProvider({ id, label, url, apiKey, getToken, fetch: doFetch = (...a) => globalThis.fetch(...a), timeoutMs = 12000 }) {
 if (!id || !/^https?:\/\/\S+$/.test(url || '')) throw Error('A live provider needs an id and a function URL.');
 if (!/^https:\/\//.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) throw Error('A live provider URL must use HTTPS.');
 return Object.freeze({
  id, label: label || id, live: true,
  async quotes(market, symbols) {
   const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
   try {
    const token = getToken ? await getToken() : null;
    const res = await doFetch(url, { method: 'POST', signal: ctl.signal, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(apiKey ? { apikey: apiKey } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ market, symbols }) });
    let data = null; try { data = await res.json(); } catch { /* not JSON */ }
    if (res.status === 404) throw new MarketDataError('Live prices are not set up yet: deploy the "quotes" Supabase function (README > Live prices).', 404);
    if (!res.ok) throw new MarketDataError((data?.error || label + ' prices unavailable') + ' (' + res.status + ')', res.status);
    return { quotes: Array.isArray(data?.quotes) ? data.quotes : [], errors: Array.isArray(data?.errors) ? data.errors : [] };
   } catch (e) {
    if (e instanceof MarketDataError) throw e;
    if (e?.name === 'AbortError') throw new MarketDataError(label + ' did not respond in time.');
    if (globalThis.navigator?.onLine === false) throw new MarketDataError('Cannot reach ' + label + '. You are offline.');
    // Online but the request was blocked: a missing Supabase function answers 404 without the
    // CORS headers the browser needs, so the browser hides it and reports a network error.
    const err = new MarketDataError('Live prices are not available. Usually the "quotes" Supabase function is not deployed yet (README > Live prices), or this web address is not in its ALLOWED_ORIGINS. Check your connection too.');
    err.setup = true;
    throw err;
   } finally { clearTimeout(timer); }
  }
 });
}

const price2 = n => Math.round(Number(n) * 100) / 100;

export function createMarketData(providers = {}) {
 const forMarket = m => providers[m] || manualProvider;
 return {
  provider: forMarket,
  isLive: m => forMarket(m).live,
  // Returns only well-formed quotes for symbols that were asked for, plus per-symbol errors.
  async quotes(market, symbols) {
   const wanted = new Set(symbols.map(s => String(s).toUpperCase()));
   if (!wanted.size) return { quotes: [], errors: [] };
   const p = forMarket(market), raw = await p.quotes(market, [...wanted]);
   const quotes = (raw.quotes || []).flatMap(q => {
    const symbol = String(q?.symbol || '').toUpperCase(), price = price2(q?.price), at = new Date(q?.at || Date.now()), prev = price2(q?.previousClose);
    return wanted.has(symbol) && Number.isFinite(price) && price > 0 && price <= 1e9 && !isNaN(at) ? [{
     symbol, price, at: at.toISOString(),
     source: typeof q.source === 'string' && /^[a-z0-9-]{1,20}$/.test(q.source) ? q.source : p.id,
     previousClose: Number.isFinite(prev) && prev > 0 ? prev : null,
     state: ['open', 'closed'].includes(q.state) ? q.state : 'unknown'
    }] : [];
   });
   const errors = (raw.errors || []).flatMap(e => wanted.has(String(e?.symbol || '').toUpperCase()) ? [{ symbol: String(e.symbol).toUpperCase(), message: String(e.message || 'No price').slice(0, 120) }] : []);
   return { quotes, errors };
  }
 };
}
