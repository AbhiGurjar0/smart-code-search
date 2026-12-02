import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare, fileResults } from '../search/engine';
import { Options } from '../search/types';
const options: Options = { query: 'function getUser(){return user;}', mode: 'smart', minSimilarity: 75, caseSensitive: true, maxResults: 500, include: '', exclude: '' };
test('ranks literal, formatted, and renamed functions and maps CRLF offsets', () => {
	const formatted = 'function getUser() {\r\n  return user;\r\n}';
	const source = ['function getEmployee(){return employee;}', formatted, options.query].join('\r\n');
	const matches = prepare(options)(source);
	assert.deepEqual(matches.map(m => m.kind), ['exact','normalized','fuzzy']);
	assert.equal(source.slice(matches[1].start, matches[1].end), formatted);
	assert.ok(matches[2].score < 100 && matches[2].score >= 75);
	assert.deepEqual(fileResults(source, '', '', matches, 2).map(h => [h.line,h.lastLine]), [[5,5],[2,4]]);
});
test('preserves word boundaries, quoted whitespace and multiple occurrences', () => {
	const find = (q: string, s: string) => prepare({...options, query:q, mode:'normalized'})(s);
	assert.equal(find('returntrue','return true').length, 0);
	assert.equal(find('"a b"', '"ab"').length, 0);
	for (const [query, source] of [['print(a)', 'print( a )'], ['<X a={x}/>', '<X\n a = {x} />'], ['x->y;', 'x -> y ;']]) {
		assert.equal(find(query, source + '\n' + source).length, 2);
	}
});
test('literal punctuation, insensitive offsets and fuzzy typo threshold', () => {
	assert.equal(prepare({...options, query: '[a]', caseSensitive:false, mode:'exact'})('İ[A]')[0].start, 1);
	const opts = {...options, query:'getUser', mode:'fuzzy' as const};
	assert.equal(prepare(opts)('getUsr')[0].score, 86);
	assert.equal(prepare({...opts,minSimilarity:90})('getUsr').length, 0);
});
test('scores a complete long function with renamed identifiers', () => {
	const body = Array.from({length:80},(_,i) => 'let item'+i+' = record.value;').join('\n');
	const query = 'function collect(record){' + body + '}';
	const matches = prepare({...options,query})(query.replaceAll('record','entry'));
	assert.ok(matches.some(m => m.kind === 'fuzzy' && m.score >= 75 && m.start === 0));
});
