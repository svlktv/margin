import { useSyncExternalStore } from 'react';

export const hostedWeb = import.meta.env.MODE === 'hosted';
export const desktopBuild = import.meta.env.MODE === 'desktop';
export const hostedDataPath = '/vault';
export const hostedNetworkPath = '/config/any-sync.yml';

export const teamServer = hostedWeb && (typeof document !== 'undefined') && !!document.head?.hasAttribute('data-margin-team');

let deskAllowed = !teamServer;
let teamOwner = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
};

export function useDeskAccess () {
	return useSyncExternalStore(subscribe, () => deskAllowed);
}

export function useTeamOwner () {
	return useSyncExternalStore(subscribe, () => teamOwner);
}

export async function teamProfile (id?: string, phrase?: string) {
	const response = await fetch('/team/profile', {
		method: id ? 'POST' : 'GET',
		headers: { 'X-Margin-Client': 'web', 'Content-Type': 'application/json' },
		body: id ? JSON.stringify({ id, phrase }) : undefined,
		cache: 'no-store',
	});
	if (!response.ok) throw new Error('profile');
	const data = response.status === 204 ? {} : await response.json();
	if (!id && ((deskAllowed !== (data.desk === true)) || (teamOwner !== (data.owner === true)))) {
		deskAllowed = data.desk === true;
		teamOwner = data.owner === true;
		listeners.forEach(listener => listener());
	};
	return data;
}

export async function uploadHostedFile (file: File): Promise<string> {
	const response = await fetch('/api/web-upload', {
		method: 'POST',
		headers: { 'Content-Type': 'application/octet-stream', 'X-Margin-Filename': encodeURIComponent(file.name) },
		body: file,
	});
	if (!response.ok) throw new Error(`Upload failed: ${response.status}`);
	return (await response.json()).path;
}
