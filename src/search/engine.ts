import { Hit, Match, Options } from './types';

interface Token { value: string; start: number; end: number; name: boolean }
// Quoted literals are atomic. Word tokens retain their boundaries when whitespace disappears.
const lex = /("""|''')[\s\S]*?\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[\p{L}\p{M}\p{N}_$]+|[^\s]/gu;
const keywords = new Set('function return if else const let var def class public private static void int for while async await import from true false null new export fn func in'.split(' '));
function tokenize(text: string, sensitive: boolean): Token[] {
	return Array.from(text.matchAll(lex), m => {
		const raw = m[0];
		return { value: sensitive ? raw : raw.toLowerCase(), start: m.index, end: m.index + raw.length,
			name: /^[\p{L}_$]/u.test(raw) && !keywords.has(raw.toLowerCase()) };
	});
}
function distance(a: string, b: string) {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 0; i < a.length; i++) {
		let diagonal = row[0];
		row[0] = i + 1;
		for (let j = 0; j < b.length; j++) {
			const old = row[j + 1];
			row[j + 1] = Math.min(row[j] + 1, old + 1, diagonal + Number(a[i] !== b[j]));
			diagonal = old;
		}
	}
	return row[b.length];
}
function replacement(a: Token, b: Token, single: boolean) {
	if (a.value === b.value) { return 0; }
	if (!a.name || !b.name) { return 1; }
	const length = Math.max(a.value.length, b.value.length);
	const difference = length > 64 ? 1 : distance(a.value, b.value) / length;
	return single ? difference : 0.35 + 0.55 * difference;
}
export function prepare(options: Options) {
	const query = tokenize(options.query, options.caseSensitive);
	const n = query.length;
	const literal = options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const exact = new RegExp(literal, options.caseSensitive ? 'gu' : 'giu');
	// Prefix table for linear-time normalized substring matching.
	const prefix = new Uint32Array(n);
	for (let i = 1, j = 0; i < n; i++) {
		while (j && query[i].value !== query[j].value) { j = prefix[j - 1]; }
		if (query[i].value === query[j].value) { j++; }
		prefix[i] = j;
	}
	return (text: string): Match[] => {
		const found: Match[] = [];
		if (options.mode === 'exact' || options.mode === 'smart') {
			for (const m of text.matchAll(exact)) {
				found.push({ start: m.index, end: m.index + m[0].length, kind: 'exact', score: 100 });
			}
		}
		if (options.mode === 'exact' || !n) { return found; }
		const tokens = tokenize(text, options.caseSensitive);
		for (let i = 0, j = 0; i < tokens.length; i++) {
			while (j && tokens[i].value !== query[j].value) { j = prefix[j - 1]; }
			if (tokens[i].value === query[j].value) { j++; }
			if (j === n) {
				found.push({ start: tokens[i - n + 1].start, end: tokens[i].end, kind: 'normalized', score: 100 });
				j = prefix[j - 1];
			}
		}
		if (options.mode !== 'normalized' && options.minSimilarity < 100) {
			fuzzyCandidates(query, tokens, options.minSimilarity, found);
		}
		return deduplicate(found);
	};
}

function fuzzyCandidates(query: Token[], tokens: Token[], minimum: number, found: Match[]) {
	const n = query.length;
	const counts = new Map<string, number>();
	for (const token of tokens) { counts.set(token.value, 1 + (counts.get(token.value) ?? 0)); }
	const anchors = query.map((t, index) => ({ value: t.value, index, count: counts.get(t.value) ?? 0 }))
		.filter(a => a.count).sort((a, b) => a.count - b.count).slice(0, 4);
	const starts = new Set<number>();
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		for (const anchor of anchors) {
			if (t.value === anchor.value) {
				const start = i - anchor.index;
				for (const shift of [0, -1, 1]) {
					if (start + shift >= 0) { starts.add(start + shift); }
				}
			}
		}
		if (n === 1 && t.name && query[0].name) {
			const a = query[0].value;
			if (Math.abs(t.value.length - a.length) <= Math.ceil(a.length * (1 - minimum / 100)) + 1 &&
				(t.value.includes(a.slice(0, Math.ceil(a.length / 2))) || t.value.includes(a.slice(Math.ceil(a.length / 2))))) {
				starts.add(i);
			}
		}
	}
	if (n > 64) {
		scoreLongWindows(query, tokens, starts, minimum, found);
		return;
	}
	const slack = n === 1 ? 0 : Math.min(8, Math.ceil(n * 0.25));
	for (const start of starts) {
		const width = Math.min(tokens.length - start, n + slack);
		if (width < Math.max(1, n - slack)) { continue; }
		let row = Array.from({ length: width + 1 }, (_, i) => i);
		for (let i = 1; i <= n; i++) {
			let diagonal = row[0];
			row[0] = i;
			for (let j = 1; j <= width; j++) {
				const old = row[j];
				row[j] = Math.min(old + 1, row[j - 1] + 1,
					diagonal + replacement(query[i - 1], tokens[start + j - 1], n === 1));
				diagonal = old;
			}
		}
		let best = -1, length = 0;
		for (let j = Math.max(1, n - slack); j <= width; j++) {
			const score = Math.round(100 * (1 - row[j] / Math.max(n, j)));
			if (score > best) { best = score; length = j; }
		}
		if (best >= minimum && best < 100) {
			found.push({ start: tokens[start].start, end: tokens[start + length - 1].end, score: best, kind: 'fuzzy' });
		}
	}
}

// Rolling token-pair overlap bounds the cost of comparing complete functions.
// Structural pairs give renamed identifiers partial credit.
function scoreLongWindows(query: Token[], tokens: Token[], starts: Set<number>, minimum: number, found: Match[]) {
	const pair = (a: Token, b: Token, structural: boolean) => JSON.stringify([
		structural && a.name ? null : a.value, structural && b.name ? null : b.value
	]);
	const n = query.length;
	const metrics = [false, true].map(structural => {
		const wanted = new Map<string, number>();
		for (let i = 1; i < n; i++) {
			const key = pair(query[i - 1], query[i], structural);
			wanted.set(key, (wanted.get(key) ?? 0) + 1);
		}
		return { structural, wanted, window: new Map<string, number>(), overlap: 0 };
	});
	function slide(i: number, delta: number) {
		for (const m of metrics) {
			const key = pair(tokens[i - 1], tokens[i], m.structural);
			const needed = m.wanted.get(key);
			if (!needed) { continue; }
			const old = m.window.get(key) ?? 0;
			m.window.set(key, old + delta);
			m.overlap += Math.min(needed, old + delta) - Math.min(needed, old);
		}
	}
	if (!starts.size) { return; }
	for (let i = 1; i < Math.min(n, tokens.length); i++) { slide(i, 1); }
	for (let i = 0; i < tokens.length - 1; i++) {
		const length = Math.min(n, tokens.length - i);
		if (starts.has(i)) {
			const score = Math.min(99, Math.round(100 * (metrics[0].overlap + metrics[1].overlap) / (n + length - 2)));
			if (score >= minimum) {
				found.push({start:tokens[i].start, end:tokens[i + length - 1].end, kind:'fuzzy', score});
			}
		}
		slide(i + 1, -1);
		if (i + n < tokens.length) { slide(i + n, 1); }
	}
}

function deduplicate(matches: Match[]) {
	matches.sort((a, b) => b.score - a.score || Number(b.kind === 'exact') - Number(a.kind === 'exact') || a.start - b.start);
	const buckets = new Map<number, Match[]>();
	return matches.filter(m => {
		const first = Math.floor(m.start / 128), last = Math.floor((m.end - 1) / 128);
		for (let i = first; i <= last; i++) {
			if (buckets.get(i)?.some(other => Math.min(other.end, m.end) - Math.max(other.start, m.start) >=
				0.6 * Math.min(m.end - m.start, other.end - other.start))) { return false; }
		}
		for (let i = first; i <= last; i++) {
			const bucket = buckets.get(i) ?? [];
			bucket.push(m);
			buckets.set(i, bucket);
		}
		return true;
	});
}

export function rank(a: Hit, b: Hit) {
	return b.score - a.score || Number(b.kind === 'exact') - Number(a.kind === 'exact') ||
		a.file.localeCompare(b.file) || a.start - b.start;
}
export function fileResults(text: string, file: string, path: string, matches: Match[], limit: number): Hit[] {
	const lines = [0];
	for (const m of text.matchAll(/\r\n|\r|\n/g)) { lines.push(m.index + m[0].length); }
	function line(offset: number) {
		let lo = 0, hi = lines.length;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >>> 1;
			if (lines[mid] <= offset) { lo = mid; } else { hi = mid; }
		}
		return lo + 1;
	}
	return matches.slice(0, limit).map(m => ({ ...m, file, path, line: line(m.start), lastLine: line(m.end - 1),
		before: text.slice(Math.max(lines[line(m.start)-1], m.start-60), m.start),
		after: text.slice(m.end, Math.min(m.end+120, (lines[line(m.end-1)] ?? text.length))).trimEnd(),
		preview: text.slice(m.start, Math.min(m.end, m.start + 400)) + (m.end - m.start > 400 ? '…' : '') }));
}
