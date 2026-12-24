export const hostedWeb = import.meta.env.MODE === 'hosted';
export const desktopBuild = import.meta.env.MODE === 'desktop';
export const hostedDataPath = '/vault';
export const hostedNetworkPath = '/config/any-sync.yml';

export const teamServer = hostedWeb && (typeof document !== 'undefined') && !!document.head?.hasAttribute('data-margin-team');

export async function teamProfile (id?: string, phrase?: string) {
	const response = await fetch('/team/profile', {
		method: id ? 'POST' : 'GET',
		headers: { 'X-Margin-Client': 'web', 'Content-Type': 'application/json' },
		body: id ? JSON.stringify({ id, phrase }) : undefined,
		cache: 'no-store',
	});
	if (!response.ok) throw new Error('profile');
	return response.status === 204 ? {} : response.json();
}
