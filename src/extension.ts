import * as vscode from 'vscode';
import { SearchView } from './view/provider';
import { FileCache } from './workspace/files';

export function activate(context: vscode.ExtensionContext) {
	const cache = new FileCache();
	const view = new SearchView(context.extensionUri, cache);
	const watcher = vscode.workspace.createFileSystemWatcher('**/*');
	context.subscriptions.push(view, watcher, watcher.onDidChange(uri => cache.invalidate(uri)),
		watcher.onDidDelete(uri => cache.invalidate(uri)),
		vscode.workspace.onDidSaveTextDocument(doc => cache.invalidate(doc.uri)),
		vscode.window.registerWebviewViewProvider('smartCodeSearch.view', view, {webviewOptions:{retainContextWhenHidden:true}}),
		vscode.commands.registerCommand('smartCodeSearch.open', async () => {
			await vscode.commands.executeCommand('smartCodeSearch.view.focus');
			view.action('focus');
		}),
		vscode.commands.registerCommand('smartCodeSearch.clear', () => view.action('clear')),
		vscode.commands.registerCommand('smartCodeSearch.refresh', () => view.action('refresh')),
		vscode.commands.registerCommand('smartCodeSearch.settings', () => vscode.commands.executeCommand('workbench.action.openSettings','smartCodeSearch')));
}
