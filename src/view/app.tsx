import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Hit, modes, Options, Update } from '../search/types';
import './style.css';

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void; getState(): Options | undefined; setState(value: Options): void };
const api = acquireVsCodeApi();
const labels = { smart:'Smart', exact:'Exact', normalized:'Ignore whitespace', fuzzy:'Fuzzy' };
function Icon({name}: {name:'search'|'expand'}) {
	return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
		{name === 'search' ? <><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></> :
			<path d="M2 6h20M2 12h15a3 3 0 0 1 0 6h-5m2-3-3 3 3 3M2 18h6"/>}</svg>;
}
function FileGroup({file, path, count, children}: {file: string; path: string; count: number; children: ReactNode}) {
	const [expanded, setExpanded] = useState(true);
	const region = useId();
	const slash = path.lastIndexOf('/');
	const name = path.slice(slash + 1);
	const directory = path.slice(0, Math.max(0, slash));
	return <div className="group">
		<div className="file-row">
			<button className="disclosure" aria-expanded={expanded} aria-controls={region}
				aria-label={`${expanded ? 'Collapse' : 'Expand'} matches in ${path}`}
				onClick={() => setExpanded(!expanded)}><span aria-hidden="true">›</span></button>
			<button className="file-link" title={`Open ${path}`} aria-label={`Open ${path}`}
				onClick={() => api.postMessage({type:'openFile', file})}>
				<span className="ext" aria-hidden="true">{name.match(/\.([a-z0-9]{1,4})$/i)?.[1].toUpperCase() ?? '◇'}</span>
				<strong>{name}</strong><span className="path">{directory}</span><span className="count">{count}</span>
			</button>
		</div>
		<div id={region} hidden={!expanded}>{children}</div>
	</div>;
}
function App() {
	const [options, setOptions] = useState<Options>();
	const [state, setState] = useState<Update>();
	const [status, setStatus] = useState('');
	const [running, setRunning] = useState(false);
	const [expanded, expand] = useState(false);
	const [flat, setFlat] = useState(false);
	const sequence = useRef(0);
	const input = useRef<HTMLTextAreaElement>(null);
	const latest = useRef(options);
	latest.current = options;
	function update<K extends keyof Options>(key: K, value: Options[K]) {
		if (options) { const next = {...options,[key]:value}; setOptions(next); api.setState(next); }
	}
	function search() {
		const current = latest.current;
		if (!current?.query.trim()) { input.current?.focus(); return; }
		setStatus(''); setState(undefined); setRunning(true);
		api.postMessage({type:'search', options:current});
	}
	useEffect(() => {
		function receive(e: MessageEvent) {
			const msg = e.data;
			switch (msg?.type) {
				case 'init': setOptions(api.getState() ?? msg.options); requestAnimationFrame(() => input.current?.focus()); break;
				case 'results': setState(msg.state); sequence.current = msg.sequence; setRunning(!msg.state.done); break;
				case 'error': setStatus(msg.message); setRunning(false); break;
				case 'cancelled': setStatus('Search cancelled.'); setRunning(false); break;
				case 'action':
					if (msg.action === 'refresh') { search(); }
					if (msg.action === 'focus') { input.current?.focus(); }
					if (msg.action === 'clear' && latest.current) {
						const cleared = {...latest.current,query:''};
						api.setState(cleared); setOptions(cleared); setState(undefined); setStatus(''); setRunning(false);
						api.postMessage({type:'clear'}); input.current?.focus();
					}
					break;
			}
		}
		window.addEventListener('message',receive);
		api.postMessage({type:'ready'});
		return () => window.removeEventListener('message',receive);
	}, []);
	if (!options) { return null; }
	const hits = state?.hits ?? [];
	const groups = new Map<string, number[]>();
	hits.forEach((h,i) => { const indices = groups.get(h.file) ?? []; indices.push(i); groups.set(h.file, indices); });
	function result(hit: Hit, i: number) {
		return <button className="result" key={hit.file + '#' + hit.start} onClick={() => api.postMessage({type:'open', index:i, sequence:sequence.current})}>
			{flat && <span className="path">{hit.path}</span>}
			<span className="row"><span className="location">{hit.line === hit.lastLine ? 'Line ' + hit.line : 'Lines ' + hit.line + '–' + hit.lastLine} <small>{hit.kind === 'normalized' ? 'Normalized' : hit.kind === 'exact' ? 'Exact' : 'Fuzzy'}</small></span>
			<span className={'score ' + (hit.score===100?'perfect':hit.score>=90?'close':'similar')}>{hit.score}% match</span></span>
			<pre>{hit.before}<mark>{hit.preview}</mark>{hit.after}</pre>
		</button>;
	}
	return <main>
		<div className="query"><textarea ref={input} aria-label="Code snippet" rows={expanded?8:2} maxLength={8192}
			placeholder="Search for a code snippet" spellCheck={false} value={options.query}
			onChange={e => update('query',e.target.value)} onKeyDown={e => {
				if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); search(); }
			}}/><div className="tools"><button aria-label="Match case" title="Match case" aria-pressed={options.caseSensitive}
				onClick={() => update('caseSensitive',!options.caseSensitive)}>Aa</button>
			<button aria-label="Expand input" title="Expand input" aria-pressed={expanded} onClick={() => expand(!expanded)}><Icon name="expand"/></button>
			<button aria-label="Search" title="Search (Ctrl/⌘ + Enter)" disabled={!options.query.trim()} onClick={search}><Icon name="search"/></button></div></div>
		<div className="modes" aria-label="Search mode">{modes.map(mode => <button key={mode}
			aria-pressed={options.mode===mode} onClick={() => update('mode',mode)}>{labels[mode]}</button>)}</div>
		<label className="row" htmlFor="similarity">Minimum similarity <span>{options.minSimilarity}%</span></label>
		<input id="similarity" type="range" min="0" max="100" value={options.minSimilarity}
			disabled={options.mode==='exact'||options.mode==='normalized'} onChange={e=>update('minSimilarity',+e.target.value)}/>
		<details className="filters"><summary>Files to include / exclude</summary>
			{(['include','exclude'] as const).map(key => <label key={key}>Files to {key} · one glob per line
				<textarea rows={2} maxLength={2048} placeholder={key==='include'?'*.tsx':'**/*.test.ts'} value={options[key]} onChange={e=>update(key,e.target.value)}/></label>)}
			<label>Maximum results<input type="number" min="1" max="5000" value={options.maxResults} onChange={e=>update('maxResults',Math.min(5000,Math.max(1,Math.floor(+e.target.value))))}/></label>
		</details>
		<section><div aria-live="polite" role="status">{status || (running ? 'Searching… ' + (state?.scanned ?? 0) + ' files scanned' :
			state ? (state.total ? state.total + ' result' + (state.total===1?'':'s') + ' in ' + state.files + ' file' + (state.files===1?'':'s') : 'No matches') + ' · ' + state.ms + ' ms'
			: 'Enter a snippet to search this workspace.')}</div>
			{running && <button onClick={()=>api.postMessage({type:'cancel'})}>Cancel search</button>}
			{state && state.total>hits.length && <small>Showing the top {hits.length} matches</small>}
			{state?.done && !!state.skipped && <small>{state.skipped} oversized, binary or unreadable entries skipped</small>}
			{!!hits.length && <button className="layout" aria-pressed={flat} onClick={()=>setFlat(!flat)}>{flat?'Group by file':'Show ranked list'}</button>}
			{flat ? hits.map(result) : Array.from(groups, ([file, indices]) =>
				<FileGroup key={file} file={file} path={hits[indices[0]].path} count={indices.length}>
					{indices.map(i => result(hits[i], i))}
				</FileGroup>)}</section>
	</main>;
}
createRoot(document.getElementById('root')!).render(<App/>);
