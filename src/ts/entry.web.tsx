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
import { hostedWeb, hostedDataPath } from './lib/web/hosted';
import React from 'react';

let theme = '';
try {
	theme = JSON.parse(localStorage.getItem('anytype_config') || '{}')?.theme || '';
} catch {};
const dark = theme ? (theme === 'dark') : window.matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.classList.add(dark ? 'themeDark' : 'themeLight');
document.body.style.backgroundColor = dark ? '#171717' : '#fff';

const url = new URL(window.location.href);
const storedAddress = localStorage.getItem('anytype_serverAddress') || '';
const serverAddress = hostedWeb ? `${url.origin}/rpc` : (
	url.searchParams.get('server') || (storedAddress.startsWith('http') ? storedAddress : '') || 'http://127.0.0.1:31008'
);
const dataPath = hostedWeb ? hostedDataPath : (
	url.searchParams.get('dataPath') || localStorage.getItem('anytype_dataPath') || ''
);

if (!hostedWeb) {
	localStorage.setItem('anytype_serverAddress', serverAddress);
	if (dataPath) localStorage.setItem('anytype_dataPath', dataPath);
};

if (url.searchParams.has('server') || url.searchParams.has('dataPath')) {
	url.searchParams.delete('server');
	url.searchParams.delete('dataPath');
	window.history.replaceState({}, '', url);
};

// Deep link: save initial URL path as redirect for the app to pick up after auth
if (url.pathname !== '/') {
	localStorage.setItem('anytype_redirect', JSON.stringify(url.pathname + url.search));
}

// Configure the global config object
(window as any).AnytypeGlobalConfig = {
	serverAddress,
	dataPath,
};

// Set up the Electron mock BEFORE importing app
(window as any).Electron = electronMock;

// Mark this as web version
(window as any).isWebVersion = true;

if (hostedWeb && 'serviceWorker' in navigator) {
	navigator.serviceWorker.register('/margin-sw.js').catch(() => {
		console.warn('Margin could not register its offline page');
	});
};

if (!hostedWeb && 'Notification' in window && Notification.permission === 'default') {
	Notification.requestPermission();
};

// Use dynamic imports to ensure window.Electron is set up first
async function bootstrap() {
	const { createRoot } = await import('react-dom/client');
	const { default: App } = await import('./app');

	const container = document.getElementById('root');
	if (container) {
		const root = createRoot(container);
		root.render(<App />);
	}
}

bootstrap().catch(console.error);
