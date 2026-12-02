import * as vscode from 'vscode';
import { randomBytes, createHash } from 'node:crypto';
import { FileCache } from '../workspace/files';
import { runSearch } from '../workspace/search';
import { Options, Update, validOptions } from '../search/types';

export function defaults(): Options {
	const c = vscode.workspace.getConfiguration('smartCodeSearch');
	return { query: '', mode: c.get('defaultMode','smart'), minSimilarity: c.get('minSimilarity',75),
		maxResults: c.get('maxResults',500), caseSensitive: c.get('caseSensitive',true), include:'', exclude:'' };
}

export class SearchView implements vscode.WebviewViewProvider, vscode.Disposable {
	private view?: vscode.WebviewView;
	private current?: vscode.CancellationTokenSource;
	private state?: Update;
	private hashes = new Map<string,string>();
	private sequence = 0;
	private decoration = vscode.window.createTextEditorDecorationType({ backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
		border: '1px solid', borderColor: new vscode.ThemeColor('editor.findMatchBorder') });
	private timer?: NodeJS.Timeout;
	constructor(private readonly root: vscode.Uri, private readonly cache: FileCache) {}
	dispose() { this.stop(); clearTimeout(this.timer); this.decoration.dispose(); }
	private stop() { this.current?.cancel(); this.current?.dispose(); this.current = undefined; }
	action(action: string) { void this.view?.webview.postMessage({ type: 'action', action }); }
	resolveWebviewView(view: vscode.WebviewView) {
		this.view = view;
		const web = view.webview;
		const dist = vscode.Uri.joinPath(this.root, 'dist');
		web.options = {enableScripts:true, localResourceRoots:[dist]};
		const nonce = randomBytes(24).toString('hex');
		const resource = (name: string) => web.asWebviewUri(vscode.Uri.joinPath(dist, name));
		web.onDidReceiveMessage(async msg => {
			if (!msg || typeof msg !== 'object') { return; }
			switch (msg.type) {
				case 'ready': await web.postMessage({type:'init', options:defaults()}); break;
				case 'search':
					if (validOptions(msg.options)) { await this.search(msg.options); }
					break;
				case 'cancel': this.stop(); await web.postMessage({type:'cancelled'}); break;
				case 'clear': this.stop(); this.state = undefined; this.hashes.clear(); break;
				case 'openFile': {
					const hit = this.state?.hits.find(h => h.file === msg.file);
					if (hit) {
						try { await vscode.window.showTextDocument(vscode.Uri.parse(hit.file)); }
						catch { void vscode.window.showWarningMessage('Could not open this file. It may have moved or been deleted.'); }
					}
					break;
				}
				case 'open':
					if (Number.isInteger(msg.index) && msg.sequence === this.sequence) {
						try { await this.open(msg.index); }
						catch { void vscode.window.showWarningMessage('This result is unavailable. Refresh the search to update it.'); }
					}
					break;
			}
		});
		view.onDidDispose(() => { this.stop(); this.view = undefined; });
		web.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource}; script-src 'nonce-${nonce}'"><link rel="stylesheet" href="${resource('app.css')}"><title>Smart Code Search</title></head><body><div id="root"></div><script nonce="${nonce}" src="${resource('app.js')}"></script></body></html>`;
	}
	private async search(options: Options) {
		this.stop();
		this.state = undefined;
		const source = this.current = new vscode.CancellationTokenSource();
		try {
			if (!vscode.workspace.workspaceFolders?.length) { throw new Error('Open a workspace folder to search its files.'); }
			await runSearch(vscode.Uri.joinPath(this.root,'dist').fsPath, options, this.cache, source.token, (state, hashes) => {
				if (this.current !== source) { return; }
				this.state = state;
				this.hashes = hashes;
				void this.view?.webview.postMessage({ type:'results', state, sequence: ++this.sequence });
			});
		} catch (err) {
			if (this.current === source) {
				void this.view?.webview.postMessage({type:'error', message: err instanceof Error ? err.message : 'Search failed.'});
			}
		} finally {
			if (this.current === source) { this.current = undefined; source.dispose(); }
		}
	}
	private async open(index: number) {
		const hit = this.state?.hits[index];
		if (!hit) { return; }
		const hash = this.hashes.get(hit.file);
		const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(hit.file));
		if (createHash('sha256').update(doc.getText()).digest('hex') !== hash) {
			void vscode.window.showInformationMessage('This file changed. Refresh the search to navigate to its current matches.');
			return;
		}
		const editor = await vscode.window.showTextDocument(doc);
		const range = new vscode.Selection(doc.positionAt(hit.start), doc.positionAt(hit.end));
		editor.selection = range;
		editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
		clearTimeout(this.timer);
		for (const visible of vscode.window.visibleTextEditors) { visible.setDecorations(this.decoration, []); }
		editor.setDecorations(this.decoration, [range]);
		this.timer = setTimeout(() => editor.setDecorations(this.decoration, []), 1200);
	}
}
