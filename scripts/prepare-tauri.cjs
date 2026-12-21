const { execFileSync } = require('node:child_process');
const { copyFileSync, existsSync, mkdirSync } = require('node:fs');
const { join, resolve } = require('node:path');

const root = resolve(__dirname, '..');
const rustHost = () => execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(/^host:\s+(\S+)/m)?.[1];
const target = process.env.TAURI_ENV_TARGET_TRIPLE || process.env.CARGO_BUILD_TARGET || rustHost();
const source = join(root, 'dist', 'anytypeHelper.exe');
const directory = join(root, 'src-tauri', 'binaries');

if (!/^x86_64-pc-windows-(msvc|gnu|gnullvm)$/.test(target || '')) {
	throw new Error(`Preparing the Margin desktop engine requires a Windows x64 Rust target, received ${target || 'no target'}.`);
};
if (!existsSync(source)) {
	throw new Error('Anytype Heart is missing. Fetch the middleware for this checkout before building Margin.');
};

mkdirSync(directory, { recursive: true });
copyFileSync(source, join(directory, `anytypeHelper-${target}.exe`));
