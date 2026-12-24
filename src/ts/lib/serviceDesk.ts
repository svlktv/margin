import { useEffect, useSyncExternalStore } from 'react';
import { desktopBuild, hostedWeb } from './web/hosted';
import { deskConnection, requestDesk, type DeskConnection, type DeskRequest, type DeskResponse, type DeskUser } from './serviceDeskProtocol';

interface Session {
	connection: DeskConnection;
	user: DeskUser;
	unread: number;
}

const sessions = new Map<string, Session>();
const restoring = new Map<string, Promise<void>>();
const restored = new Set<string>();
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

function transport<T> (connection: DeskConnection, request: DeskRequest, signal?: AbortSignal): Promise<DeskResponse<T>> {
	if (window.isWebVersion) return requestDesk<T>(connection, request, signal);
	return Renderer.send('marginDeskRequest', connection, request);
}

export const deskDefaultOrigin = () => hostedWeb ? window.location.origin : '';

export function deskError (status: number) {
	const keys = { 401: 'marginDeskInvalidKey', 403: 'marginDeskForbidden', 404: 'marginDeskNotFound',
		409: 'marginDeskChanged', 422: 'marginDeskInvalid' };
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

export function restoreDesk (accountId: string) {
	if (!accountId || inBrowser() || restored.has(accountId) || sessions.has(accountId)) return;
	if (restoring.has(accountId)) return restoring.get(accountId);
	const work = (async () => {
		try {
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
	if (reply?.status === 401) publish(accountId);
	if (!reply || reply.status < 200 || reply.status >= 300) throw Object.assign(new Error(deskError(reply?.status)), { status: reply?.status });
	if (typeof reply.unread === 'number' && reply.unread !== current.unread) publish(accountId, { ...current, unread: reply.unread });
	if (request.path === '/me' && reply.data) {
		const user = reply.data as DeskUser;
		if (user.role !== current.user.role || user.name !== current.user.name) publish(accountId, { ...current, user });
	};
	return reply;
}

export function useDeskUnread (accountId: string) {
	const session = useDeskSession(accountId);
	const connection = session?.connection;
	useEffect(() => {
		if (!accountId) return;
		const controller = new AbortController();
		const update = () => {
			if (!sessions.has(accountId)) {
				void restoreDesk(accountId);
				return;
			};
			void callDesk(accountId, { path: '/notifications' }, controller.signal).catch(() => {});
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
	return session?.unread || 0;
}
