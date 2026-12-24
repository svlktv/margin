/**
 * Web entry point for running Anytype in a browser.
 * This initializes the Electron mock before loading the main app.
 *
 * IMPORTANT: We use dynamic imports to ensure the Electron mock is set up
 * BEFORE any other code (like app.tsx) tries to access window.Electron.
 * Static imports are hoisted and execute before any other code.
 */

// First, set up the Electron mock BEFORE any imports that might use it
import { electronMock } from './lib/web/electronMock';
import { desktopBuild, hostedWeb, hostedDataPath } from './lib/web/hosted';
import React from 'react';

let theme = '';
try {
	theme = JSON.parse(localStorage.getItem('anytype_config') || '{}')?.theme || '';
} catch {};
const dark = theme ? (theme === 'dark') : window.matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.classList.add(dark ? 'themeDark' : 'themeLight');
document.body.style.backgroundColor = dark ? '#171717' : '#fff';

const url = new URL(window.location.href);
const originalSearch = url.search;

if (url.searchParams.has('server') || url.searchParams.has('dataPath')) {
	url.searchParams.delete('server');
	url.searchParams.delete('dataPath');
	window.history.replaceState({}, '', url);
};

// Deep link: save initial URL path as redirect for the app to pick up after auth
if ((url.pathname !== '/') && (url.pathname !== '/invite/')) {
	localStorage.setItem('anytype_redirect', JSON.stringify(url.pathname + url.search));
}

if (hostedWeb && 'serviceWorker' in navigator) {
	navigator.serviceWorker.register('/margin-sw.js').catch(() => {
		console.warn('Margin could not register its offline page');
	});
};

if (!hostedWeb && !desktopBuild && 'Notification' in window && Notification.permission === 'default') {
	Notification.requestPermission();
};

// Use dynamic imports to ensure window.Electron is set up first
async function bootstrap() {
	if (desktopBuild) {
		const { connectDesktop } = await import('./lib/web/desktop');
		const { serverAddress, dataPath } = await connectDesktop(electronMock);
		(window as any).AnytypeGlobalConfig = { serverAddress, dataPath };
	} else {
		const params = new URLSearchParams(originalSearch);
		const storedAddress = localStorage.getItem('anytype_serverAddress') || '';
		const serverAddress = hostedWeb ? `${url.origin}/rpc` : (
			params.get('server') || (storedAddress.startsWith('http') ? storedAddress : '') || 'http://127.0.0.1:31008'
		);
		const dataPath = hostedWeb ? hostedDataPath : (
			params.get('dataPath') || localStorage.getItem('anytype_dataPath') || ''
		);
		if (!hostedWeb) {
			localStorage.setItem('anytype_serverAddress', serverAddress);
			if (dataPath) localStorage.setItem('anytype_dataPath', dataPath);
		};
		(window as any).AnytypeGlobalConfig = { serverAddress, dataPath };
	};

	(window as any).Electron = electronMock;
	(window as any).isWebVersion = true;
	const { createRoot } = await import('react-dom/client');
	const { default: App } = await import('./app');

	const container = document.getElementById('root');
	if (container) {
		const root = createRoot(container);
		root.render(<App />);
	}
}

bootstrap().catch(error => {
	console.error(error);
	if (desktopBuild) {
		document.getElementById('bubble-loader')?.remove();
		const container = document.getElementById('root');
		if (container) container.textContent = 'Margin could not start.';
	};
});
