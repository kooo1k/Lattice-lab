'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { Logo } from '@/components/Logo';
import { api } from '@/lib/api';
import { fmtNum, fmtP, verdictInfo } from '@/lib/format';
import { formatDay } from '@/lib/time';
import { StudyChart } from './StudyChart';
import { asFit, drivers, scale, specification, unit, type Fit } from './model';
import s from './research.module.css';

function Inspector({ study }: { study: Fit }) {
  const slopes = study.payload.coefficients.filter(c => c.term !== 'intercept');
  const [term, setTerm] = useState(slopes[0].term);
  const [delta, setDelta] = useState(1);
  const c = slopes.find(d => d.term === term)!;
  const amount = scale(c, delta);
  const rate = unit(term) === 'bp';
  const limit = rate ? 50 : 5;
  return <aside className={s.card}>
    <div className={s.row}><h2>Estimate explorer</h2><button className={s.reset} onClick={() => setDelta(1)}>Reset</button></div>
    <label className={s.control}>Driver
      <select value={term} onChange={event => {setTerm(event.target.value); setDelta(1);}}>
        {slopes.map(d => <option value={d.term} key={d.term}>{drivers[d.term]}</option>)}
      </select>
    </label>
    <label className={s.control}><span className={s.row}>Input change <strong>{delta > 0 ? '+' : ''}{delta} {unit(term)}</strong></span>
      <input type="range" min={-limit} max={limit} step={rate ? 1 : .1} value={delta} onChange={event => setDelta(event.target.valueAsNumber)}/>
    </label>
    <div className={s.row}><small>−{limit} {unit(term)}</small><small>0</small><small>+{limit} {unit(term)}</small></div>
    <div className={s.impact}>
      Associated BTC return
      <output>{fmtNum(amount.estimate, 3)}%</output>
      <div>95% interval &nbsp; {fmtNum(amount.low)}% to {fmtNum(amount.high)}%</div>
    </div>
    <p className={s.note}>Uses the full-sample coefficient, holding other inputs fixed. This measures historical association only.</p>
  </aside>;
}

function Evidence({ study }: { study: Fit }) {
  const [tab,setTab] = useState('Coefficients');
  const { coefficients,diagnostics } = study.payload;
  return <section className={s.card}>
    <div className={s.tabs}>{['Coefficients','Diagnostics','Sources'].map(t =>
      <button key={t} aria-pressed={tab===t} onClick={()=>setTab(t)}>{t}</button>)}</div>
    {tab === 'Coefficients' && <div className={s.tableWrap}><table>
      <thead><tr><th>Model term</th><th>Unit</th><th>Estimate</th><th>95% interval</th><th>Std. error</th><th>p-value</th></tr></thead>
      <tbody>{coefficients.map(c=><tr key={c.term}>
        <td>{drivers[c.term] ?? 'Intercept'}</td><td data-label="Unit">{c.term==='intercept'?'%':'% per '+unit(c.term)}</td>
        <td data-label="Estimate">{fmtNum(c.estimate,4)}</td><td data-label="95% interval">{fmtNum(c.ciLow,4)} to {fmtNum(c.ciHigh,4)}</td>
        <td data-label="Std. error">{fmtNum(c.se,4)}</td><td data-label="p-value">{fmtP(c.p)}</td>
      </tr>)}</tbody>
    </table></div>}
    {tab === 'Diagnostics' && <>
      <p>{study.payload.finding}</p>
      {diagnostics.map(d=><details key={d.id}><summary>{d.label} &nbsp; · &nbsp; {d.p===null ? fmtNum(d.stat) : 'p '+fmtP(d.p)}</summary>{d.detail}</details>)}
      {study.method.assumptions.map(a=><details key={a.name}><summary>{a.name}</summary>{a.detail}</details>)}
    </>}
    {tab === 'Sources' && <>
      {study.provenance.map((p,i)=><details key={i}><summary>{p.source.toUpperCase()} · {p.endpoint} · {formatDay(p.asOf)}</summary>
        <p>Fetched {p.fetchedAt} · As of {p.asOf}</p>
        {p.cleaning.map((c,j)=><p key={j}>{c.detail} ({c.count})</p>)}
      </details>)}
      <p className={s.note}>Data hash · {study.params.dataHash || 'Unavailable'}</p>
    </>}
  </section>;
}

function Handoff({ study }: {study: Fit}) {
  const [status,setStatus] = useState('');
  const text = 'Use Lattice estimate_relationship with these inputs. Report units, uncertainty, diagnostics and sources. Compare the data cutoff before interpreting differences.\n'+JSON.stringify(specification(study),null,2);
  return <>
    <h2>Continue with MCP</h2>
    <p>Copy the regression inputs into a client connected to Lattice. Running the tool records a study in the client’s configured workspace.</p>
    <pre>{text}</pre>
    <button className={s.primary} onClick={async ()=>{
      try { await navigator.clipboard.writeText(text); setStatus('Copied'); }
      catch { setStatus('Select and copy the text above.'); }
    }}>Copy research request</button> <span role="status">{status}</span>
    <details><summary>Connect a local client</summary>
      <p>Install services/api/requirements-mcp.txt with Python 3.12. Start the Lattice API, then add a stdio server to your client.</p>
      <pre>{JSON.stringify({mcpServers:{lattice:{command:'<absolute Python path>',args:['<project>/services/api/research_mcp.py'],env:{LATTICE_API_URL:'http://127.0.0.1:8000',LATTICE_MCP_WORKSPACE:study.params.workspaceId || 'research-demo'}}}},null,2)}</pre>
      <p>Replace both path placeholders. Use a trusted API. Workspace names group tests and do not restrict access.</p>
    </details>
  </>;
}

export default function Workspace({initial,captured}:{initial:Fit;captured:string}) {
  const [study,setStudy] = useState(initial);
  const [view,setView] = useState<'mcp'|'edit'>('mcp');
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const {fit,spec} = study.payload;
  const open = (next: typeof view) => {setError(''); setView(next); dialog.current?.showModal();};
  const mode = study === initial ? 'Snapshot · '+formatDay(captured) :
    study.provenance.some(p=>p.sample) ? 'Sample data' : study.params.snapshotAt ? 'Snapshot · '+formatDay(String(study.params.snapshotAt)) :
    study.params.dataMode === 'live' ? 'Live data' : 'Engine result';
  async function refit(form:FormData) {
    const terms = form.getAll('driver').map(id=>({id:String(id)}));
    if (!terms.length) return setError('Select at least one driver.');
    const from = form.get('from')+'T00:00:00Z', to = form.get('to')+'T00:00:00Z';
    if (from>=to) return setError('Choose a start date before the end date.');
    setError(''); setBusy(true);
    try {
      const result = await api.runStudy({studyId:'model_fit',workspaceId:'macro',record:true,range:{from,to},
        params:{y:'btc',terms,estimator:'HAC',hacLags:5,rollingWindow:60}});
      setStudy(asFit(result)); dialog.current?.close();
    } catch (e) {setError(e instanceof Error ? e.message : 'Unable to run the study. Check the engine connection.');}
    finally {setBusy(false);}
  }
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({mode,capturedAt:study===initial?captured:study.params.snapshotAt,study},null,2)],{type:'application/json'}));
    const a=document.createElement('a'); a.href=url; a.download='lattice-btc-'+study.range.to.slice(0,10)+'.json'; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  return <div className={s.shell}>
    <header><div className={s.row}><Logo/>
      <nav><Link href="/research" aria-current="page">Research</Link><Link prefetch={false} href="/app/macro">Workstation</Link><Link prefetch={false} href="/lab">Hypothesis lab</Link></nav>
      <button className={s.primary} onClick={()=>open('mcp')}><span aria-hidden="true">⌘</span> Use with MCP</button>
    </div></header>
    <main>
      <div className={s.row}>
        <div><div className={s.eyebrow}>Macro research &nbsp; / &nbsp; BTC</div>
        <h1>Bitcoin &amp; macro</h1>
        <div className={s.meta}><span>{mode}</span> {formatDay(study.range.from)} — {formatDay(study.range.to)} · Daily</div></div>
        <div className={s.actions}>
          <button onClick={download}>↓ &nbsp; Export JSON</button>
          <button onClick={()=>open('edit')}>Edit study</button>
        </div>
      </div>
      <div className={s.strip}>
        <div>Observations<strong>{fit.n}</strong></div>
        <div>Variation explained<strong>{fmtNum(fit.r2*100,2)}%</strong></div>
        <div>Method<strong>{spec.estimator} · {spec.hacLags} lags</strong></div>
        <div>Statistical verdict<strong>{verdictInfo(study.verdict)?.label ?? 'Unavailable'}</strong></div>
      </div>
      <div className={s.split} key={String(study.params.reproducibilityKey || study.params.dataHash)}>
        <StudyChart study={study}/><Inspector study={study}/>
      </div>
      <Evidence study={study}/>
      <footer className={s.row}>Data by CoinGecko API · FRED <span>Historical estimates · Uncertainty shown at 95%</span></footer>
    </main>
    <dialog ref={dialog} aria-label={view==='mcp'?'Continue with MCP':'Edit study'} onCancel={e=>{if(busy)e.preventDefault();}}>
      <button className={s.close} aria-label="Close" disabled={busy} onClick={()=>dialog.current?.close()}>×</button>
      {view==='mcp'?<Handoff study={study}/>:<form key={String(study.params.dataHash)} onSubmit={e=>{e.preventDefault();void refit(new FormData(e.currentTarget));}}>
        <h2>Edit study</h2><p>Estimate daily Bitcoin returns using the selected inputs. The first selected driver supplies the rolling chart.</p>
        <fieldset><legend>Drivers</legend>
          {Object.entries(drivers).map(([id,name])=><label key={id}><input name="driver" type="checkbox" value={id} defaultChecked={spec.terms.some(t=>t.id===id)}/> {name} ({unit(id)})</label>)}
        </fieldset>
        <div className={s.row}>{(['from','to'] as const).map(k=><label className={s.control} key={k}>{k==='from'?'From':'To'}<input name={k} type="date" required defaultValue={study.range[k].slice(0,10)}/></label>)}</div>
        <p>Uses midnight UTC cutoffs, five HAC lags and a 60-observation window. Running requires an API and records the study in the macro ledger.</p>
        {error && <p role="alert">{error}</p>}
        <button disabled={busy} className={s.primary}>{busy?'Running…':'Run study'}</button>
      </form>}
    </dialog>
  </div>;
}
