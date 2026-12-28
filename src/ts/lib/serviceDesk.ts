import { useEffect, useSyncExternalStore } from 'react';
import { desktopBuild, hostedWeb, useDeskAccess } from './web/hosted';
import { deskConnection, requestDesk, requestTeamDesk, type DeskConnection, type DeskReminder, type DeskNotice, type DeskRequest, type DeskResponse, type DeskUser } from './serviceDeskProtocol';

type Connection = DeskConnection | { accountId: string };

interface Session {
	connection: Connection;
	user: DeskUser;
	unread: number;
	needsReply?: DeskReminder[];
}

const sessions = new Map<string, Session>();
const restoring = new Map<string, Promise<void>>();
const restored = new Set<string>();
const teamErrors = new Map<string, string>();
const listeners = new Set<() => void>();
const inBrowser = () => window.isWebVersion && !desktopBuild;
const credentialName = (accountId: string) => 'margin-service-desk:' + accountId;
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
};
const publish = (accountId: string, session?: Session) => {
	if (session) sessions.set(accountId, session);
	else sessions.delete(accountId);
	for (const listener of listeners) listener();
};

function transport<T> (connection: Connection, request: DeskRequest, signal?: AbortSignal): Promise<DeskResponse<T>> {
	if ('accountId' in connection) return requestTeamDesk<T>(connection.accountId, request, signal);
	if (window.isWebVersion) return requestDesk<T>(connection, request, signal);
	return Renderer.send('marginDeskRequest', connection, request);
}

export const deskDefaultOrigin = () => hostedWeb ? window.location.origin : '';

export function deskError (status: number) {
	const keys = { 401: 'marginDeskInvalidKey', 403: 'marginDeskForbidden', 404: 'marginDeskNotFound',
		409: 'marginDeskChanged', 413: 'marginDeskFileLimit', 422: 'marginDeskInvalid' };
	return translate(keys[status] || 'marginDeskUnavailable');
}

export async function connectDesk (accountId: string, address: string, key: string) {
	let connection: DeskConnection;
	try {
		connection = deskConnection(deskDefaultOrigin() || address, key);
	} catch {
		throw new Error(translate('marginDeskCredentials'));
	};
	const reply = await transport<DeskUser>(connection, { path: '/me' }).catch(() => null);
	if (reply?.status !== 200 || !reply.data) throw Object.assign(new Error(deskError(reply?.status)), { status: reply?.status });
	if (S.Auth.account?.id !== accountId) return;
	restored.add(accountId);
	if (!inBrowser()) {
		await Renderer.send('keytarSet', credentialName(accountId), JSON.stringify(connection));
	};
	publish(accountId, { connection, user: reply.data, unread: 0 });
}

export function useTeamError (accountId: string) {
	return useSyncExternalStore(subscribe, () => teamErrors.get(accountId));
}

export function deskLibrary () {
	return sessions.get(S.Auth.account?.id)?.user.librarySpaceId;
}

async function joinTeam (accountId: string) {
	const connection = { accountId };
	const name = U.Space.getProfile()?.name || '';
	const reply = await transport<DeskUser>(connection, { path: '/session', method: 'POST', body: { name } }).catch(() => null);
	if (S.Auth.account?.id !== accountId) return;
	if ((reply?.status === 200) && reply.data) {
		teamErrors.delete(accountId);
		publish(accountId, { connection, user: reply.data, unread: 0 });
	} else {
		teamErrors.set(accountId, translate(reply?.status === 403 ? 'marginDeskTeamDenied' : 'marginDeskUnavailable'));
		publish(accountId);
	};
}

export function restoreDesk (accountId: string) {
	if (!accountId || sessions.has(accountId)) return;
	if (!hostedWeb && (inBrowser() || restored.has(accountId))) return;
	if (restoring.has(accountId)) return restoring.get(accountId);
	const work = (async () => {
		try {
			if (hostedWeb) {
				await joinTeam(accountId);
				return;
			};
			const value = await Renderer.send('keytarGet', credentialName(accountId));
			if (!value) {
				restored.add(accountId);
				return;
			};
			const saved = JSON.parse(value);
			const connection = deskConnection(saved.origin, saved.key);
			const reply = await transport<DeskUser>(connection, { path: '/me' });
			if (S.Auth.account?.id === accountId && !restored.has(accountId)) {
				if (reply?.status === 401) restored.add(accountId);
				if (reply?.data && reply.status === 200) {
					restored.add(accountId);
					publish(accountId, { connection, user: reply.data, unread: 0 });
				};
			};
		} catch {
			// A temporary backend or keychain failure can be retried on the next poll.
		};
	})();
	restoring.set(accountId, work);
	void work.finally(() => restoring.delete(accountId));
	return work;
}

export async function disconnectDesk (accountId: string) {
	restored.add(accountId);
	publish(accountId);
	if (!inBrowser()) await Renderer.send('keytarDelete', credentialName(accountId));
}

export function useDeskPageAccess () {
	const allowed = useDeskAccess();
	useEffect(() => {
		if (allowed) return;
		// Empty dashboards have no browser route. Drop the inaccessible URL
		// before opening the last document, which supplies its own URL.
		window.history.replaceState(null, '', '/');
		U.Space.openDashboardOrVoid({ replace: true });
		Preview.toastShow({ text: translate('marginDeskAccessClosed') });
	}, [ allowed ]);
	return allowed;
}

export function useDeskSession (accountId: string) {
	const session = useSyncExternalStore(subscribe, () => sessions.get(accountId));
	useEffect(() => { void restoreDesk(accountId); }, [ accountId ]);
	return session;
}

export async function callDesk<T> (accountId: string, request: DeskRequest, signal?: AbortSignal) {
	const session = sessions.get(accountId);
	if (!session || S.Auth.account?.id !== accountId) throw new Error(deskError(401));
	const reply = await transport<T>(session.connection, request, signal).catch(error => {
		if (signal?.aborted) throw error;
		throw new Error(deskError(0));
	});
	const current = sessions.get(accountId);
	if (signal?.aborted || current?.connection !== session.connection || S.Auth.account?.id !== accountId) {
		throw new DOMException('Service Desk session changed', 'AbortError');
	};
	if ((reply?.status === 401) || (hostedWeb && (reply?.status === 403) && (request.path === '/me'))) {
		if (hostedWeb) teamErrors.set(accountId, translate('marginDeskTeamDenied'));
		publish(accountId);
	};
	if (!reply || reply.status < 200 || reply.status >= 300) throw Object.assign(new Error(deskError(reply?.status)), { status: reply?.status });
	if (typeof reply.unread === 'number') {
		const needsReply = reply.needsReply || current.needsReply;
		if ((reply.unread !== current.unread) || !U.Common.compareJSON(needsReply || [], current.needsReply || [])) {
			publish(accountId, { ...current, unread: reply.unread, needsReply });
		};
	};
	if ([ '/me', '/library', '/session' ].includes(request.path) && reply.data) {
		const user = reply.data as DeskUser;
		if ((user.role !== current.user.role) || (user.name !== current.user.name) || (user.librarySpaceId !== current.user.librarySpaceId)) publish(accountId, { ...current, user });
	};
	return reply;
}

const alertsKey = (accountId: string) => 'margin:desk-alerts:' + accountId;
export const alertsEnabled = (accountId: string) => localStorage.getItem(alertsKey(accountId)) === '1';
export const noticeText = (notice: DeskNotice) => notice.urgent ? translate('marginDeskReplyNeeded') : notice.status ? translate('marginDeskStatus_' + notice.status) :
	translate('marginDeskNotice_' + notice.kind);

export async function setDeskAlerts (accountId: string, enabled: boolean) {
	if (enabled && window.isWebVersion) {
		if (!('Notification' in window) || (await Notification.requestPermission() !== 'granted')) return false;
	};
	localStorage.setItem(alertsKey(accountId), enabled ? '1' : '0');
	return true;
}

async function showDeskAlert (accountId: string, notice: DeskNotice) {
	const id = 'desk-' + accountId + '-' + notice.id;
	const title = (notice.urgent ? translate('marginDeskReplyNeeded') : 'Margin') + ' · SD-' + notice.ticketId;
	const text = notice.urgent ? notice.title : noticeText(notice);
	if (!window.isWebVersion) {
		await Renderer.send('notification', { id, title, text });
		return;
	};
	if (!('Notification' in window) || (Notification.permission !== 'granted')) return;
	const registration = hostedWeb && await navigator.serviceWorker?.getRegistration();
	if (registration?.active) {
		await registration.showNotification(title, { body: text, requireInteraction: !!notice.urgent, tag: id, icon: '/margin-192.png' });
	} else {
		new Notification(title, { body: text, requireInteraction: !!notice.urgent, tag: id });
	};
}

export function useDeskUnread (accountId: string) {
	const session = useDeskSession(accountId);
	const connection = session?.connection;
	const profileName = hostedWeb && accountId ? U.Space.getProfile()?.name : '';
	useEffect(() => {
		if (!profileName || !session || (profileName === session.user.name)) return;
		void callDesk<DeskUser>(accountId, { path: '/session', method: 'POST', body: { name: profileName } }).catch(() => {});
	}, [ accountId, profileName, session?.user.name ]);
	useEffect(() => {
		if (!accountId) return;
		const controller = new AbortController();
		let latest: number | undefined;
		const update = () => {
			if (!sessions.has(accountId)) {
				void restoreDesk(accountId);
				return;
			};
			void callDesk<DeskNotice[]>(accountId, { path: '/notifications' }, controller.signal).then(({ data }) => {
				const previous = latest;
				latest = Math.max(previous || 0, data[0]?.id || 0);
				if (previous === undefined) return;
				for (const notice of data) {
					if ((notice.id <= previous) || notice.read) continue;
					if (notice.urgent) Preview.toastShow({ text: noticeText(notice) + ' · SD-' + notice.ticketId });
					if (alertsEnabled(accountId)) void showDeskAlert(accountId, notice).catch(() => {});
				};
			}).catch(() => {});
			void callDesk<DeskUser>(accountId, { path: '/me' }, controller.signal).catch(() => {});
		};
		update();
		const timer = window.setInterval(update, 20000);
		window.addEventListener('focus', update);
		return () => {
			controller.abort();
			window.clearInterval(timer);
			window.removeEventListener('focus', update);
		};
	}, [ accountId, connection ]);
	return { unread: session?.unread || 0, needsReply: session?.needsReply || [] };
}
