const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, mkdirSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const rustHost = () => execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host:\s+(\S+)/m)?.[1];
const target = process.env.TAURI_ENV_TARGET_TRIPLE || process.env.CARGO_BUILD_TARGET || rustHost();
const source = process.env.MARGIN_HEART_BINARY ?
	resolve(process.env.MARGIN_HEART_BINARY) : join(root, 'dist', 'anytypeHelper.exe');
const directory = join(root, 'src-tauri', 'binaries');

if (!/^x86_64-pc-windows-(msvc|gnu|gnullvm)$/.test(target || '')) {
	throw new Error(`Preparing the Margin desktop engine requires a Windows x64 Rust target, received ${target || 'no target'}.`);
};
if (!existsSync(source)) {
	throw new Error(`The Heart executable was not found at ${source}.`);
};

mkdirSync(directory, { recursive: true });
copyFileSync(source, join(directory, `anytypeHelper-${target}.exe`));

const manifest = join(root, 'src-tauri', 'Cargo.toml');
const metadata = JSON.parse(execFileSync('cargo', [
	'metadata', '--manifest-path', manifest, '--locked', '--format-version', '1', '--filter-platform', target,
], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
const webview = metadata.packages.find(pkg => pkg.name === 'webview2-com-sys');
if (!webview) {
	throw new Error('The WebView2 SDK could not be located in the locked Rust dependencies.');
};
copyFileSync(join(dirname(webview.manifest_path), 'x64', 'WebView2Loader.dll'), join(directory, 'WebView2Loader.dll'));
