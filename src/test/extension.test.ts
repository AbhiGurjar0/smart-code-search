import assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { resolve } from 'node:path';
import { runSearch } from '../workspace/search';
import { FileCache } from '../workspace/files';
import { Options, Update } from '../search/types';

suite('Workspace search in VS Code', () => {
	const options: Options = { query:'needle(1)', mode:'smart', caseSensitive:true, minSimilarity:75, maxResults:10, include:'', exclude:'' };
	const cache = new FileCache();
	const dist = resolve(__dirname,'../../dist');
	async function search(extra: Partial<Options> = {}) {
		const token = new vscode.CancellationTokenSource();
		let last: Update | undefined;
		try { await runSearch(dist,{...options,...extra},cache,token.token,s => { last = s; }); }
		finally { token.dispose(); }
		assert.ok(last?.done);
		return last;
	}
	test('discovers both roots, dirty buffers, nested ignore rules and binary exclusions', async () => {
		const [first, second] = vscode.workspace.workspaceFolders!;
		assert.equal(first.name,'first');
		async function write(root: vscode.WorkspaceFolder, path: string, value: string) {
			const uri = vscode.Uri.joinPath(root.uri,path);
			await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri,'..'));
			await vscode.workspace.fs.writeFile(uri,Buffer.from(value));
			return uri;
		}
		await write(first,'.gitignore','*.skip\n');
		await write(first,'hidden.skip','needle(1)');
		await write(first,'nested/.gitignore','!visible.skip\n');
		await write(first,'nested/visible.skip','needle ( 1 )');
		await write(first,'node_modules/lib.js','needle(1)');
		await write(first,'generated/api.js','needle(1)');
		await write(first,'bytes','needle(1)\0');
		const uri = await write(second,'dirty.py','old()');
		const doc = await vscode.workspace.openTextDocument(uri);
		const edit = new vscode.WorkspaceEdit();
		edit.insert(uri,new vscode.Position(0,0),'needle(1)\nneedle(1)\n');
		await vscode.workspace.applyEdit(edit);
		assert.ok(doc.isDirty);
		const state = await search();
		assert.equal(state.total,3);
		assert.equal(state.files,2);
		assert.deepEqual(state.hits.map(h=>h.path), ['second/dirty.py','second/dirty.py','first/nested/visible.skip']);
		assert.equal((await search({include:'*.py',maxResults:1})).hits.length,1);
		assert.equal((await search({exclude:'*.py'})).total,1);
	});
	test('cancels before completion', async () => {
		const source = new vscode.CancellationTokenSource();
		let done = false;
		try {
			await runSearch(dist,options,cache,source.token,s => { done = s.done; source.cancel(); }).catch(err => {
				if (!source.token.isCancellationRequested) { throw err; }
			});
			assert.ok(source.token.isCancellationRequested);
			assert.equal(done,false);
		} finally { source.dispose(); }
	});
	test('opens the contributed sidebar', async () => {
		await vscode.commands.executeCommand('smartCodeSearch.open');
		assert.ok((await vscode.commands.getCommands()).includes('smartCodeSearch.refresh'));
	});
});

if (process.env.SCS_BENCHMARK) {
	suite('Generated workspace benchmark', () => {
		test('ranks all 1,024 files while retaining the top 20', async function () {
			this.timeout(120000);
			const { writeFile, mkdir } = await import('node:fs/promises');
			const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
			const directory = resolve(root,'bench');
			await mkdir(directory, {recursive:true});
			const filler = '// workspace benchmark filler for token scanning\n'.repeat(100);
			for (let batch = 0; batch < 32; batch++) {
				await Promise.all(Array.from({length:32}, (_,i) => writeFile(resolve(directory,(32*batch+i)+'.ts'),
					filler + 'function getEmployee(){return employee;}\n')));
			}
			const token = new vscode.CancellationTokenSource();
			try {
				let last: Update | undefined;
				await runSearch(resolve(__dirname,'../../dist'), {query:'function getUser(){return user;}',mode:'smart',
					caseSensitive:true,minSimilarity:75,maxResults:20,include:'bench/**',exclude:''},new FileCache(),token.token,s => {last=s;});
				assert.equal(last?.total,1024);
				assert.equal(last.hits.length,20);
				console.log(`Scanned ${last.scanned} files in ${last.ms} ms`);
			} finally { token.dispose(); }
		});
	});
}
