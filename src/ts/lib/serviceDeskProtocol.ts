
export type DeskRole = 'employee' | 'specialist' | 'admin';
export type DeskStatus = 'waiting_support' | 'in_progress' | 'waiting_response' | 'done' | 'closed';
export type DeskPriority = 'low' | 'normal' | 'high' | 'critical';
export type DeskNoticeKind = 'new_ticket' | 'internal_note' | 'reply' | 'assigned' | 'unassigned' | 'participant' | 'status_changed';

export interface DeskPerson { id: string; name: string }
export interface DeskUser extends DeskPerson { login?: string; librarySpaceId?: string; role: DeskRole; active: boolean }
export interface DeskAccess { user: DeskUser; key: string }
export interface DeskDocument { id: string; spaceId: string }
export interface DeskAttachment { id: string; name: string; size: number }
export interface DeskPart {
	type: 'text';
	style: number;
	text: string;
	marks: { type: number; param?: string; range: { from: number; to: number } }[];
	checked?: boolean;
	lang?: string;
}
export interface DeskReply {
	parts?: DeskPart[];
	attachments?: DeskAttachment[];
	author: DeskPerson; body: string; internal: boolean; documents: DeskDocument[]; createdAt: number;
}
export interface DeskEvent {
	actor: DeskPerson; createdAt: number; status?: DeskStatus; assignee?: string; priority?: DeskPriority;
}
export interface DeskQueue { id: string; name: string; active: boolean; revision?: number; assignee?: string }
export interface DeskSummary {
	queueId?: string;
	id: number; title: string; status: DeskStatus; priority: DeskPriority;
	author: DeskPerson; assignee: string | null; updatedAt: number;
}
export interface DeskTicket extends DeskSummary {
	lastUnreadNotice?: number;
	closesAt?: number;
	parts?: DeskPart[];
	participants?: string[]; revision: number | null; description: string; documents?: DeskDocument[]; replies: DeskReply[]; events: DeskEvent[];
	allowedStatuses: DeskStatus[]; createdAt: number;
}
export interface DeskNotice {
	id: number; ticketId: number; title?: string; kind: DeskNoticeKind; urgent?: boolean; status?: DeskStatus; read: boolean; createdAt: number;
}
export interface DeskConnection { origin: string; key: string }
export interface DeskRequest { path: string; method?: 'GET' | 'POST' | 'PATCH'; body?: unknown; responseType?: 'blob' }
export type DeskReminder = Pick<DeskSummary, 'id' | 'title'>;
export interface DeskResponse<T> { needsReply?: DeskReminder[]; status: number; data?: T; next?: number; unread?: number }

export const deskStatuses: DeskStatus[] = [ 'waiting_support', 'in_progress', 'waiting_response', 'done', 'closed' ];
export const deskPriorities: DeskPriority[] = [ 'low', 'normal', 'high', 'critical' ];
export const deskRoles: DeskRole[] = [ 'employee', 'specialist', 'admin' ];

export function deskConnection (address: string, key: string): DeskConnection {
	const url = new URL(address.trim());
	const loopback = [ 'localhost', '127.0.0.1', '[::1]' ].includes(url.hostname);
	if ((!loopback || url.protocol !== 'http:') && url.protocol !== 'https:') throw new Error('address');
	if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('address');
	const value = key.trim();
	if (!/^[\da-f]{64}$/i.test(value)) throw new Error('key');
	return { origin: url.origin, key: value };
}

export async function requestDesk<T> (connection: DeskConnection, request: DeskRequest, signal?: AbortSignal, transport = fetch): Promise<DeskResponse<T>> {
	const verified = deskConnection(connection.origin, connection.key);
	return sendDesk(verified.origin, { 'X-Margin-Desk-Key': verified.key }, 'omit', request, signal, transport);
}

export function requestTeamDesk<T> (accountId: string, request: DeskRequest, signal?: AbortSignal): Promise<DeskResponse<T>> {
	return sendDesk(window.location.origin, { 'X-Margin-Account': accountId }, 'same-origin', request, signal, fetch);
}

async function sendDesk<T> (origin: string, headers: Record<string, string>, credentials: RequestCredentials,
	request: DeskRequest, signal: AbortSignal | undefined, transport: typeof fetch): Promise<DeskResponse<T>> {
	const [ pathname ] = request.path.split('?');
	if (!/^\/(?:me|session|common-spaces?|team-directory|queues|members|library|staff|tickets(?:\/\d+(?:\/(?:replies(?:\/upload)?|participants|links|files\/[a-f0-9]{32}))?)?|users(?:\/[a-f0-9-]+(?:\/access-key)?)?|notifications(?:\/\d+)?)$/.test(pathname)) {
		throw new Error('path');
	};
	if (request.method && ![ 'GET', 'POST', 'PATCH' ].includes(request.method)) throw new Error('method');
	const form = request.body instanceof FormData ? request.body : undefined;

	const response = await transport(origin + '/api/service-desk/v1' + request.path, {
		method: request.method || 'GET',
		headers: {
			...headers,
			...(!form && (request.body !== undefined) ? { 'Content-Type': 'application/json' } : {}),
		},
		body: form || (request.body === undefined ? undefined : JSON.stringify(request.body)),
		redirect: 'error',
		credentials,
		cache: 'no-store',
		signal,
	});

	if (!response.ok || response.status === 204) return { status: response.status };
	if (request.responseType === 'blob') return { status: response.status, data: (await response.blob()) as T };
	const content = await response.json();
	return { status: response.status, data: content.data, next: content.next, unread: content.unread, needsReply: content.needsReply };
}
