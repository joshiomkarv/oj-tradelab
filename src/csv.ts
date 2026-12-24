import {symbolOf} from './engine.ts';
import type {Stock,Portfolio} from './engine.ts';
export function rowsOf(input:string):string[][] {
  const text=input.replace(/^\uFEFF/,'');
  const rows:string[][]=[]; let row:string[]=[], cell='',quoted=false;
  const endCell=()=>{row.push(cell.trim());cell='';};
  const endRow=()=>{endCell();if(row.some(Boolean))rows.push(row);row=[];};
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else if(quoted||cell===''){quoted=!quoted;}else{throw Error('Invalid CSV quotation.');}}
    else if(!quoted&&ch===',') endCell();
    else if(!quoted&&(ch==='\n'||ch==='\r')){if(ch==='\r'&&text[i+1]==='\n')i++;endRow();}
    else cell+=ch;
  }
  if(quoted)throw Error('CSV has an unclosed quotation.');
  if(cell||row.length)endRow();
  return rows;
}
export function stockCSV(input:string):Stock[]{
  const [header,...rows]=rowsOf(input);
  if(!header)throw Error('CSV file is empty.');
  const h=header.map(x=>x.toLowerCase().replace(/[^a-z0-9]/g,''));
  const si=h.findIndex(x=>['symbol','ticker','tickersymbol'].includes(x));
  const ni=h.findIndex(x=>['name','companyname','security','company','securityname'].includes(x));
  if(si<0||ni<0)throw Error('CSV requires Symbol/Ticker and Name/Company Name/Security columns.');
  const entries=new Map<string,Stock>();
  for(const [i,row] of rows.entries()){
    try{const symbol=symbolOf(row[si]??''),name=row[ni]?.trim();if(!name)throw Error('Missing company name.');entries.set(symbol,{symbol,name});}
    catch(e){throw Error('CSV data row '+(i+2)+': '+(e as Error).message);}
  }
  if(!entries.size)throw Error('CSV contains no stock rows.');
  return [...entries.values()];
}
function quote(value:unknown){
  let v=String(value??'');
  if(typeof value==='string'&&/^[\t\r\n ]*[=+\-@]/.test(v))v="'"+v;
  return '"'+v.replace(/"/g,'""')+'"';
}
export const csv=(rows:unknown[][])=>'\uFEFF'+rows.map(r=>r.map(quote).join(',')).join('\r\n');
export function exportCSV(p:Portfolio,kind:'trades'|'positions'|'journal'|'equity'|'stocks'):string {
  if(kind==='trades')return csv([['market','lot_id','symbol','quantity','entry','exit','realized_pnl','original_risk','R','opened_utc','closed_utc','strategy','entry_reason','exit_reason'],...p.exits.map(t=>[p.market,t.lotId,t.symbol,t.qty,t.entry,t.price,t.pnl,t.initialRisk,t.pnl/t.initialRisk,t.opened,t.closed,t.strategy,t.entryReason,t.exitReason])]);
  if(kind==='positions')return csv([['market','lot_id','symbol','quantity','entry','stop','target','manual_price','mark_utc','opened_utc','strategy','entry_reason'],...p.lots.map(l=>[p.market,l.id,l.symbol,l.qty,l.entry,l.stop,l.target,p.marks[l.symbol]?.price,p.marks[l.symbol]?.at,l.opened,l.strategy,l.reason])]);
  if(kind==='journal')return csv([['market','date_utc','symbol','note'],...p.notes.map(n=>[p.market,n.date,n.symbol,n.text])]);
  if(kind==='equity')return csv([['market','timestamp_utc','equity'],...p.history.map(h=>[p.market,h.at,h.equity])]);
  return csv([['symbol','name'],...p.stocks.map(s=>[s.symbol,s.name])]);
}
