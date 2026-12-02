import * as vscode from 'vscode';
import ignore from 'ignore';
import { Minimatch } from 'minimatch';
import { posix } from 'node:path';
import { Options } from '../search/types';

const excluded = new Set('node_modules .git .next dist build coverage .venv venv __pycache__ vendor'.split(' '));
function patterns(input: string) {
	// Newlines separate globs, including globs that contain brace commas.
	return input.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
		.map(s => new Minimatch(s, { dot: true, matchBase: !s.includes('/'), nonegate: true }));
}
type Rule = ReturnType<typeof ignore>;
export interface Source { uri: vscode.Uri; path: string; limit: number; document?: vscode.TextDocument }
export async function* discover(options: Options, token: vscode.CancellationToken, skipped: () => void): AsyncGenerator<Source> {
	const includes = patterns(options.include), excludes = patterns(options.exclude);
	for (const root of vscode.workspace.workspaceFolders ?? []) {
		const config = vscode.workspace.getConfiguration('smartCodeSearch', root.uri);
		const limit = config.get<number>('maxFileSizeKB', 1024) * 1024;
		const rules = { ...vscode.workspace.getConfiguration('files', root.uri).get('exclude', {}),
			...vscode.workspace.getConfiguration('search', root.uri).get('exclude', {}) };
		const globs = Object.entries(rules).map(([key, value]) => ({ pattern: new Minimatch(key, { dot: true }), value }));
		const dirty = new Map<string, vscode.TextDocument>();
		for (const doc of vscode.workspace.textDocuments) {
			if (doc.isDirty && vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.toString() === root.uri.toString()) {
				dirty.set(vscode.workspace.asRelativePath(doc.uri, false), doc);
			}
		}
		async function* walk(dir: vscode.Uri, prefix: string, inherited: { base: string; rule: Rule }[]): AsyncGenerator<Source> {
			if (token.isCancellationRequested) { return; }
			let entries: [string, vscode.FileType][];
			try { entries = await vscode.workspace.fs.readDirectory(dir); }
			catch { skipped(); return; }
			for (const key of dirty.keys()) {
				if (posix.dirname(key) === (prefix.slice(0,-1) || '.') && !entries.some(([name]) => prefix + name === key)) {
					entries.push([posix.basename(key), vscode.FileType.File]);
				}
			}
			let active = inherited;
			if (config.get('respectGitIgnore', true) && entries.some(([name]) => name === '.gitignore')) {
				try {
					const bytes = await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, '.gitignore'));
					active = [...inherited, { base: prefix, rule: ignore().add(Buffer.from(bytes).toString()) }];
				} catch { skipped(); }
			}
			const names = new Set(entries.map(([name]) => name));
			for (const [name, type] of entries) {
				if (token.isCancellationRequested) { return; }
				const folder = type === vscode.FileType.Directory;
				if (!folder && type !== vscode.FileType.File) { continue; }
				const relative = prefix + name;
				const matches = (p: Minimatch) => p.match(relative) || (folder && p.match(relative + '/'));
				if ((folder && excluded.has(name)) || excludes.some(matches)) { continue; }
				if (globs.some(({pattern, value}) => matches(pattern) && (value === true ||
					(value && typeof value === 'object' && 'when' in value && typeof value.when === 'string' &&
					names.has(value.when.replace('$(basename)', posix.parse(name).name)))))) { continue; }
				let ignored = false;
				for (const {base, rule} of active) {
					const result = rule.test(relative.slice(base.length) + (folder ? '/' : ''));
					if (result.ignored) { ignored = true; }
					if (result.unignored) { ignored = false; }
				}
				if (ignored) { continue; }
				const uri = vscode.Uri.joinPath(dir, name);
				if (folder) { yield* walk(uri, relative + '/', active); }
				else if ((!includes.length || includes.some(matches)) &&
					vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === root.uri.toString()) {
					yield { uri, path: vscode.workspace.asRelativePath(uri, true), limit, document: dirty.get(relative) };
				}
			}
		}
		yield* walk(root.uri, '', []);
	}
}

interface Entry { stamp: string; text: string }
export class FileCache {
	private entries = new Map<string, Entry>();
	private size = 0;
	invalidate(uri: vscode.Uri) {
		const key = uri.toString();
		this.size -= this.entries.get(key)?.text.length ?? 0;
		this.entries.delete(key);
	}
	async read(source: Source) {
		const doc = source.document ?? vscode.workspace.textDocuments.find(d => d.isDirty && d.uri.toString() === source.uri.toString());
		if (doc) {
			const text = doc.getText();
			return Buffer.byteLength(text) <= source.limit && !text.includes('\0') ? text : undefined;
		}
		const stat = await vscode.workspace.fs.stat(source.uri);
		if (stat.size > source.limit) { return; }
		const stamp = stat.mtime + '/' + stat.size, key = source.uri.toString();
		const cached = this.entries.get(key);
		if (cached?.stamp === stamp) { return cached.text; }
		const bytes = await vscode.workspace.fs.readFile(source.uri);
		if (bytes.length > source.limit || bytes.includes(0)) { return; }
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		if (/[\x01-\x08\x0e-\x1a]/.test(text)) { return; }
		this.invalidate(source.uri);
		this.entries.set(key, { stamp, text });
		this.size += text.length;
		while (this.size > 8 * 1024 * 1024) {
			const oldest = this.entries.keys().next().value!;
			this.invalidate(vscode.Uri.parse(oldest));
		}
		return text;
	}
}
