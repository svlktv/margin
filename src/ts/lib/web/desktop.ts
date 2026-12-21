import type { electronMock } from './electronMock';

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
		if (command === 'getInitData') return { ...(await api(id, command, args)), isPinChecked: false };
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
