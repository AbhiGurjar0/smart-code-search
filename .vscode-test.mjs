import { defineConfig } from '@vscode/test-cli';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = mkdtempSync(join(tmpdir(), 'smart-search-test-'));
for (const name of ['first', 'second']) { mkdirSync(join(fixture, name)); }
const workspace = join(fixture, 'test.code-workspace');
writeFileSync(workspace, JSON.stringify({ folders: [{path:'first'}, {path:'second'}],
	settings: {'search.exclude': {'**/generated/**': true}} }));
process.on('exit', () => rmSync(fixture, { recursive:true, force:true }));
export default defineConfig({
	files: 'out/test/**/*.test.js',
	workspaceFolder: workspace,
	useInstallation: process.env.VSCODE_EXECUTABLE ? {fromPath:process.env.VSCODE_EXECUTABLE} : undefined,
	launchArgs: ['--disable-extensions', '--disable-workspace-trust'],
	mocha: {timeout:30000}
});
