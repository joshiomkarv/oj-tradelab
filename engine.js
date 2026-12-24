                                 
                                                     
                                                                                                                                                                                  
                                                                                                                                                                                                                                         
                                                                              
                                                 
                                                   
                                                                                                                                                                                                                        
                                                                          
export const money = (n        ) => Math.round((n + Number.EPSILON) * 100) / 100;
export const now = () => new Date().toISOString();
let seq = 0;
export const id = () => Date.now().toString(36) + '-' + (++seq).toString(36) + '-' + Math.random().toString(36).slice(2, 9);
export function symbolOf(s        ) {
  const v = s.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9.&_-]{0,29}$/.test(v)) throw Error('Enter a valid stock symbol (e.g. TCS or BRK.B).');
  return v;
}
const samples                          = {
  IN: [{symbol:'RELIANCE',name:'Reliance Industries'},{symbol:'TCS',name:'Tata Consultancy Services'},{symbol:'INFY',name:'Infosys'},{symbol:'HDFCBANK',name:'HDFC Bank'},{symbol:'SBIN',name:'State Bank of India'}],
  US: [{symbol:'AAPL',name:'Apple'},{symbol:'MSFT',name:'Microsoft'},{symbol:'NVDA',name:'NVIDIA'},{symbol:'AMZN',name:'Amazon'},{symbol:'SPY',name:'SPDR S&P 500 ETF (example)'}]
};
function portfolio(market        , initial        )            {
  return {market, initial, cash: initial, risk: 1, lots: [], exits: [], notes: [], marks: {}, stocks: samples[market].map(s=>({...s})), watchlist: [], history: [{at:now(),equity:initial}]};
}
export function initialState()        { return {version:1,portfolios:{IN:portfolio('IN',300000),US:portfolio('US',1000)}}; }
export function numeric(value        , label        ) {
  const v = Number(value.trim());
  if (!value.trim() || !Number.isFinite(v) || v <= 0 || v > 1e9) throw Error(label+' must be a positive number (up to 1 billion).');
  return v;
}
function price(n        ) { if (!Number.isFinite(n)||n <= 0||n > 1e9||money(n)<=0||Math.abs(money(n)-n)>1e-7) throw Error('Prices must be positive and use at most two decimal places.'); return money(n); }
function quantity(n        ) { if (!Number.isSafeInteger(n)||n < 1||n>1e9) throw Error('Quantity must be a positive whole number.'); }
export function stats(p           ) {
  const invested = money(p.lots.reduce((s,l)=>s+l.entry*l.qty,0));
  const value = money(p.lots.reduce((s,l)=>s+(p.marks[l.symbol]?.price ?? l.entry)*l.qty,0));
  const realized = money(p.exits.reduce((s,t)=>s+t.pnl,0));
  const equity = money(p.cash+value);
  const wins = p.exits.filter(t=>t.pnl>0).length, losses=p.exits.filter(t=>t.pnl<0).length;
  const grossWin=money(p.exits.reduce((s,t)=>s+Math.max(t.pnl,0),0));
  const grossLoss=money(p.exits.reduce((s,t)=>s+Math.max(-t.pnl,0),0));
  let peak=p.initial, drawdown=0;
  for(const point of p.history){peak=Math.max(peak,point.equity);drawdown=Math.max(drawdown,peak>0?(peak-point.equity)/peak*100:0);}
  return {invested,value,realized,equity,unrealized:money(value-invested),total:money(equity-p.initial),returns:(equity/p.initial-1)*100,wins,losses,breakEven:p.exits.length-wins-losses,winRate:p.exits.length?wins/p.exits.length*100:null,profitFactor:grossLoss?grossWin/grossLoss:null,grossWin,grossLoss,drawdown,meanR:p.exits.length?p.exits.reduce((s,t)=>s+t.pnl/t.initialRisk,0)/p.exits.length:null,openRisk:money(p.lots.reduce((s,l)=>s+Math.max(l.entry-l.stop,0)*l.qty,0))};
}
function snapshot(p           )            { return {...p,history:[...p.history,{at:now(),equity:stats(p).equity}]}; }
export function size(p           , entry        , stop        , riskPct=p.risk) {
  if (![entry,stop,riskPct].every(Number.isFinite)||entry<=stop||stop<=0||riskPct<=0||riskPct>100) return null;
  const equity=stats(p).equity, budget=money(Math.max(equity,0)*riskPct/100);
  const unit=money(entry-stop);
  if(unit<=0) return null;
  const qty=Math.max(0,Math.min(Math.floor((budget+1e-8)/unit),Math.floor((p.cash+1e-8)/entry)));
  return {qty,budget,risk:money(qty*unit),cost:money(qty*entry),unit};
}
function riskOf(r        ) { if(!Number.isFinite(r)||r<0.1||r>10) throw Error('Risk must be from 0.1% to 10%.'); return r; }
                                                                                                                               
export function buy(p           , b     )            {
  const symbol=symbolOf(b.symbol), entry=price(b.entry), stop=price(b.stop), target=price(b.target);
  const riskPct=riskOf(b.risk ?? p.risk);
  quantity(b.qty);
  if(stop>=entry || target<=entry) throw Error('For a long trade: stop < entry < target.');
  const cost=money(entry*b.qty);
  if(cost>p.cash) throw Error('Insufficient paper cash.');
  const max=size(p,entry,stop,riskPct);
  if(!max || b.qty>max.qty) throw Error('Quantity exceeds your cash or the '+riskPct+'% risk limit. Reduce quantity or widen risk %.');
  const opened=now();
  const lot    ={id:id(),symbol,qty:b.qty,entry,stop,target,strategy:b.strategy.trim()||'Other',reason:b.reason.trim(),opened,initialRisk:money((entry-stop)*b.qty)};
  return snapshot({...p,cash:money(p.cash-cost),lots:[lot,...p.lots],marks:{...p.marks,[symbol]:{price:entry,at:opened}}});
}
export function sell(p           , lotId        , qty        , exit        , reason        )            {
  const l=p.lots.find(l=>l.id===lotId); if(!l) throw Error('Position no longer exists.');
  quantity(qty); const v=price(exit);
  if(qty>l.qty) throw Error('Cannot sell more than the open quantity.');
  const closed=now(), pnl=money((v-l.entry)*qty);
  const t     ={id:id(),lotId,symbol:l.symbol,qty,entry:l.entry,price:v,pnl,initialRisk:money((l.initialRisk/l.qty)*qty),opened:l.opened,closed,strategy:l.strategy,entryReason:l.reason,exitReason:reason.trim()};
  const lots=p.lots.flatMap(x=>x.id!==lotId?[x]:x.qty===qty?[]:[{...x,qty:x.qty-qty,initialRisk:money(x.initialRisk-t.initialRisk)}]);
  return snapshot({...p,cash:money(p.cash+qty*v),lots,exits:[t,...p.exits],marks:{...p.marks,[l.symbol]:{price:v,at:closed}}});
}
export function mark(p          ,symbol       ,v       )           {
  symbol=symbolOf(symbol); return snapshot({...p,marks:{...p.marks,[symbol]:{price:price(v),at:now()}}});
}
// Saves several (e.g. live) prices at once as marks, with one equity-history point.
export function markMany(p          ,prices                                          )           {
  if(!prices.length) throw Error('No prices to record.');
  const marks={...p.marks};
  for(const q of prices){const at=q.at&&!isNaN(Date.parse(q.at))?new Date(q.at).toISOString():now();marks[symbolOf(q.symbol)]={price:price(money(q.price)),at};}
  return snapshot({...p,marks});
}
export function levels(p          ,lotId       ,stop       ,target       )           {
  stop=price(stop);target=price(target);
  if(!p.lots.some(l=>l.id===lotId)) throw Error('Position no longer exists.');
  if(stop>=target) throw Error('Stop must be below target.');
  return {...p,lots:p.lots.map(l=>l.id===lotId?{...l,stop,target}:l)};
}
export function status(l    ,p          ) {
  const v=p.marks[l.symbol]?.price??l.entry;
  return v<=l.stop?'STOP HIT':v>=l.target?'TARGET HIT':'OPEN';
}
export function note(p          ,symbol       ,text       )           {
  if(!text.trim()) throw Error('Journal note cannot be empty.');
  return {...p,notes:[{id:id(),date:now(),symbol:symbol.trim()?symbolOf(symbol):'',text:text.trim()},...p.notes]};
}
export function setRisk(p          ,risk       )           {
  return {...p,risk:riskOf(risk)};
}
// Changing starting capital moves cash by the difference (a deposit or withdrawal),
// so open positions and realized P&L are kept. With no trades yet, the history restarts.
export function setCapital(p          ,amount       )           {
  const initial=money(amount);
  if(!Number.isFinite(amount)||initial<=0||initial>1e9) throw Error('Starting capital must be a positive amount (up to 1 billion).');
  const cash=money(p.cash+initial-p.initial);
  if(cash<0) throw Error('Starting capital is too low: cash would go negative with your open positions.');
  const next={...p,initial,cash};
  return !p.lots.length&&!p.exits.length?{...next,history:[{at:now(),equity:initial}]}:snapshot(next);
}
export function watch(p          ,symbol       )           {
  symbol=symbolOf(symbol);
  return {...p,watchlist:p.watchlist.includes(symbol)?p.watchlist.filter(s=>s!==symbol):[symbol,...p.watchlist]};
}
export function mergeStocks(p          , stocks        )           {
  const map=new Map(p.stocks.map(s=>[s.symbol,s]));
  for(const s of stocks) map.set(symbolOf(s.symbol),{symbol:symbolOf(s.symbol),name:s.name.trim()});
  return {...p,stocks:[...map.values()].sort((a,b)=>a.symbol.localeCompare(b.symbol))};
}
