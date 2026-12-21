import type { electronMock } from './electronMock';
import { desktopTabs } from './desktopTabs';

interface Connection {
	serverAddress: string;
	dataPath: string;
	localApiSecret: string;
};

type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export async function connectDesktop (electron: typeof electronMock): Promise<Connection> {
	const invoke: Invoke = (window as any).__TAURI__?.core?.invoke;
	if (!invoke) throw new Error('Desktop bridge is unavailable');

	const connection = await invoke<Connection>('desktop_connection');
	const api = electron.Api;
	const windowActions = new Set([ 'minimize', 'maximize', 'toggleFullScreen', 'focusWindow', 'close', 'exit', 'shutdown' ]);
	const credentialActions = { keytarGet: 'get', keytarSet: 'set', keytarDelete: 'delete' };

	electron.getGlobal = key => {
		switch (key) {
			case 'serverAddress': return connection.serverAddress;
			case 'localApiSecret': return connection.localApiSecret;
			default: return null;
		};
	};
	electron.Api = async (id, command, args = []) => {
		if (windowActions.has(command)) return invoke('desktop_window', { action: command });
		if (command === 'openUrl') return invoke('desktop_open_url', { url: String(args[0] || '') });
		if (command === 'moveNetworkConfig') return { path: args[0] };
		if (Object.prototype.hasOwnProperty.call(credentialActions, command)) {
			return invoke('desktop_credential', { action: credentialActions[command], key: String(args[0]), value: args[1] });
		};
		switch (command) {
			case 'marginPublisherConnect':
				return invoke('desktop_publisher_connect', { accountId: args[0], address: args[1], token: args[2] });
			case 'marginPublisherOrigin':
				return invoke('desktop_publisher_origin', { accountId: args[0] });
			case 'marginPublisherRequest':
				return invoke('desktop_publisher_request', { accountId: args[0], command: args[1] });
			case 'getInitData': {
				desktopTabs.setOwner(electron.storeGet('accountId') || '');
				const active = desktopTabs.active();
				return {
					...(await api(id, command, args)),
					route: active?.route,
					spaceId: active?.spaceId,
					isPinned: !!active?.isPinned,
					isPinChecked: false,
				};
			};
			case 'logout': desktopTabs.setOwner(''); break;
			case 'openTab': return desktopTabs.open(args[0], args[1]?.setActive !== false);
			case 'openTabs':
				for (const { route, data } of args[0] || []) desktopTabs.open({ ...data, route }, false);
				return;
			case 'openRouteInTab': return desktopTabs.open({ ...args[1], route: args[0] });
			case 'openSpaceInTab': {
				const existing = desktopTabs.getSnapshot().tabs.find(tab => tab.spaceId === args[0]);
				return existing ? desktopTabs.activate(existing.id) : desktopTabs.open({ spaceId: args[0] });
			};
			case 'switchToTabByRoute': {
				const tab = desktopTabs.find(args[0]);
				if (!tab?.isPinned) return false;
				desktopTabs.activate(tab.id);
				return true;
			};
			case 'updateTab': desktopTabs.updateActive(args[1] || {}); break;
		};
		return api(id, command, args);
	};

	electron.showOpenDialog = async (options = {}) => {
		const filePaths = await invoke<string[]>('desktop_pick_files', { options });
		return { filePaths, canceled: !filePaths.length };
	};
	electron.dirName = path => path.replace(/[/\\][^/\\]*$/, '');
	electron.fileName = path => path.split(/[/\\]/).pop() || '';
	return connection;
};
