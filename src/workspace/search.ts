import * as vscode from 'vscode';
import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { discover, FileCache } from './files';
import { Hit, Options, Update } from '../search/types';
import { rank } from '../search/engine';

export async function runSearch(dist: string, options: Options, cache: FileCache, token: vscode.CancellationToken,
	publish: (state: Update, hashes: Map<string,string>) => void) {
	const started = Date.now();
	const state: Update = { hits: [], files: 0, total: 0, scanned: 0, skipped: 0, ms: 0, done: false };
	const hashes = new Map<string,string>();
	const files = discover(options, token, () => state.skipped++);
	let lastUpdate = 0;
	function report(done: boolean) {
		if (token.isCancellationRequested || (!done && Date.now() - lastUpdate < 150)) { return; }
		lastUpdate = Date.now();
		publish({ ...state, hits: state.hits.slice(), ms: lastUpdate - started, done }, hashes);
	}
	const workers: Worker[] = [];
	async function run() {
		const worker = new Worker(join(dist, 'worker.js'), {workerData: options});
		workers.push(worker);
		let failure: Error | undefined;
		let rejectJob: ((e: Error) => void) | undefined;
		const fail = (e: Error) => { failure = e; rejectJob?.(e); };
		worker.on('error', fail);
		worker.on('exit', () => fail(new Error('Search worker stopped.')));
		while (!token.isCancellationRequested) {
			const next = await files.next();
			if (next.done || token.isCancellationRequested) { return; }
			const source = next.value;
			let text: string | undefined;
			try { text = await cache.read(source); } catch { /* Unreadable or unsupported encoding. */ }
			if (token.isCancellationRequested) { return; }
			if (text === undefined) { state.skipped++; report(false); continue; }
			if (failure) { throw failure; }
			const file = source.uri.toString();
			const result = await new Promise<{hits: Hit[]; count: number; hash: string}>((resolve, reject) => {
				rejectJob = reject;
				worker.once('message', resolve);
				worker.postMessage({ text, file, path: source.path });
			});
			rejectJob = undefined;
			state.scanned++;
			if (result.count) {
				state.files++;
				state.total += result.count;
				hashes.set(file, result.hash);
				state.hits = state.hits.concat(result.hits).sort(rank).slice(0, options.maxResults);
			}
			report(false);
		}
	}
	const stop = () => { for (const worker of workers) { void worker.terminate(); } };
	const cancel = token.onCancellationRequested(stop);
	try {
		await Promise.all([run(), run()]);
		report(true);
	} finally { cancel.dispose(); stop(); await files.return(undefined); }
}
