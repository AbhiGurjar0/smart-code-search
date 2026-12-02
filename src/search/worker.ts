import { parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { prepare, fileResults } from './engine';
import { Options } from './types';
const options: Options = workerData;
const search = prepare(options);
parentPort!.on('message', ({ text, file, path }: {text: string; file: string; path: string}) => {
	const matches = search(text);
	const hits = matches.length ? fileResults(text, file, path, matches, options.maxResults) : [];
	parentPort!.postMessage({ hits, count: matches.length, hash: hits.length ? createHash('sha256').update(text).digest('hex') : '' });
});
