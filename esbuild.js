const esbuild = require('esbuild');
const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');
async function build() {
	const common = { bundle: true, minify: production, sourcemap: !production, outdir: 'dist', logLevel: 'info' };
	const builds = [
		{ ...common, entryPoints: { extension: 'src/extension.ts', worker: 'src/search/worker.ts' }, platform: 'node', external: ['vscode'] },
		{ ...common, entryPoints: { app: 'src/view/app.tsx' }, platform: 'browser', define: { 'process.env.NODE_ENV': '"production"' } }
	];
	if (!watch) { await Promise.all(builds.map(options => esbuild.build(options))); return; }
	await Promise.all(builds.map(async options => {
		const context = await esbuild.context(options);
		await context.watch();
	}));
}
build().catch(err => { console.error(err); process.exitCode = 1; });
