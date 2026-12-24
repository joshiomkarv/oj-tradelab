// Market-data service: one interface for every price source, per market.
//
// The app only consumes validated quotes: { symbol, price, at, source }.
// Today both markets use manual entry. Later, live providers (e.g. Finnhub for
// US, Upstox for India) plug in through edgeFunctionProvider: the browser calls
// a backend function (such as a Supabase Edge Function) with the user's session
// token, and that function holds the provider credentials as secrets.
// Never put market-data API keys or tokens in frontend code.

export const manualProvider = Object.freeze({
 id: 'manual', label: 'Manual entry', live: false,
 async quotes() { return []; }
});

// Generic backend-function provider. Expected contract:
//   POST <url>  body: { market: 'IN' | 'US', symbols: ['TCS', ...] }
//   200 -> { quotes: [{ symbol: 'TCS', price: 3912.5, at: '2026-12-23T09:15:00Z' }] }
export function edgeFunctionProvider({ id, label, url, apiKey, getToken, fetch: doFetch = (...a) => globalThis.fetch(...a), timeoutMs = 10000 }) {
 if (!id || !/^https:\/\//.test(url || '')) throw Error('A live provider needs an id and an HTTPS function URL.');
 return Object.freeze({
  id, label: label || id, live: true,
  async quotes(market, symbols) {
   const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
   try {
    const token = getToken ? await getToken() : null;
    const res = await doFetch(url, { method: 'POST', signal: ctl.signal, cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(apiKey ? { apikey: apiKey } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify({ market, symbols }) });
    if (!res.ok) throw Error(label + ' prices unavailable (' + res.status + ').');
    const data = await res.json();
    return Array.isArray(data?.quotes) ? data.quotes : [];
   } catch (e) {
    throw Error(e?.name === 'AbortError' ? label + ' did not respond in time.' : e.message || String(e));
   } finally { clearTimeout(timer); }
  }
 });
}

export function createMarketData(providers = {}) {
 const forMarket = m => providers[m] || manualProvider;
 return {
  provider: forMarket,
  isLive: m => forMarket(m).live,
  // Returns only well-formed quotes for symbols that were asked for.
  async quotes(market, symbols) {
   const wanted = new Set(symbols.map(s => String(s).toUpperCase()));
   if (!wanted.size) return [];
   const p = forMarket(market), raw = await p.quotes(market, [...wanted]);
   return raw.flatMap(q => {
    const symbol = String(q?.symbol || '').toUpperCase(), price = Math.round(Number(q?.price) * 100) / 100, at = new Date(q?.at || Date.now());
    return wanted.has(symbol) && Number.isFinite(price) && price > 0 && price <= 1e9 && !isNaN(at) ? [{ symbol, price, at: at.toISOString(), source: p.id }] : [];
   });
  }
 };
}
