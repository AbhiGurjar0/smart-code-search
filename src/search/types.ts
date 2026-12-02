export const modes = ['smart', 'exact', 'normalized', 'fuzzy'] as const;
export type Mode = typeof modes[number];
export interface Options {
	query: string;
	mode: Mode;
	caseSensitive: boolean;
	minSimilarity: number;
	include: string;
	exclude: string;
	maxResults: number;
}
export interface Match {
	start: number;
	end: number;
	score: number;
	kind: 'exact' | 'normalized' | 'fuzzy';
}
export interface Hit extends Match {
	file: string;
	path: string;
	line: number;
	lastLine: number;
	before: string;
	after: string;
	preview: string;
}
export interface Update {
	hits: Hit[];
	total: number;
	files: number;
	scanned: number;
	skipped: number;
	ms: number;
	done: boolean;
}
export function validOptions(value: unknown): value is Options {
	if (!value || typeof value !== 'object') { return false; }
	const o = value as Options;
	return typeof o.query === 'string' && !!o.query.trim() && o.query.length <= 8192 &&
		modes.includes(o.mode) && typeof o.caseSensitive === 'boolean' &&
		Number.isInteger(o.minSimilarity) && o.minSimilarity >= 0 && o.minSimilarity <= 100 &&
		Number.isInteger(o.maxResults) && o.maxResults >= 1 && o.maxResults <= 5000 &&
		typeof o.include === 'string' && o.include.length <= 2048 &&
		typeof o.exclude === 'string' && o.exclude.length <= 2048;
}
