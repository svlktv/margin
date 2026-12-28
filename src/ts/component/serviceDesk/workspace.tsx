import React, { useEffect, useRef, useState } from 'react';
import { Icon, Loader } from 'Component';
import * as I from 'Interface';
import { hostedWeb } from 'Lib/web/hosted';
import { callDesk, noticeText } from 'Lib/serviceDesk';
import { deskPriorities, deskStatuses, type DeskAttachment, type DeskReminder, type DeskPart, type DeskNotice, type DeskPerson,
	type DeskQueue, type DeskSummary, type DeskTicket, type DeskUser } from 'Lib/serviceDeskProtocol';
import { useQueueLayout } from './queueLayout';
import { DeskDocumentLink, DeskText } from './documents';
import { DeskBlocks, messageContent, type DeskBlockRef } from './blocks';

type View = 'open' | 'all' | 'mine' | 'done' | 'notifications';
type DraftFile = { key: string; file: File };
type Draft = { body: string; parts: DeskPart[]; files?: DraftFile[] };
type ReplyMode = 'reply' | 'note';
type ReplyDrafts = Partial<Record<ReplyMode, Draft>>;
type Props = { needsReply?: DeskReminder[]; accountId: string; user: DeskUser; unread: number; entry?: string; id?: number };
const emptyTicket = () => ({ queueId: '', title: '', description: '', parts: [] as DeskPart[], priority: 'normal' });
const contentError = (text: string, documents: unknown[]) => {
	if (Array.from(text).length > 6000) return translate('marginDeskTextLimit');
	if (documents.length > 10) return translate('marginDeskDocumentLimit');
	return '';
};
const emptyDraft = (): Draft => ({ body: '', parts: [] });
const MAX_REPLY_FILES = 5;
const MAX_REPLY_FILE_BYTES = 10 * 1024 * 1024;
// The session keeps the same user object until disconnect or a role change.
const sessionDrafts = new WeakMap<DeskUser, { ticket: ReturnType<typeof emptyTicket>; replies: Map<number, ReplyDrafts> }>();
const displayDate = (time: number) => new Date(time).toLocaleString(S.Common.interfaceLang, {
	month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const shortDate = (time: number) => {
	const date = new Date(time);
	return date.toDateString() === new Date().toDateString()
		? date.toLocaleTimeString(S.Common.interfaceLang, { hour: '2-digit', minute: '2-digit' })
		: date.toLocaleDateString(S.Common.interfaceLang, { month: 'short', day: 'numeric' });
};
const statusName = (status: string) => translate('marginDeskStatus_' + status);
const priorityName = (priority: string) => translate('marginDeskPriority_' + priority);
const priorityOptions = () => deskPriorities.map(id => ({ id, name: priorityName(id) }));
const code = (id: number) => 'SD-' + id;
const Status = ({ status }: { status: DeskSummary['status'] }) => (
	<span className={'deskStatus ' + status}>{statusName(status)}</span>
);
const Avatar = ({ name }: { name: string }) => (
	<span className="deskAvatar" aria-hidden="true">{name.split(/\s+/).slice(0, 2).map(part => [...part][0]).join('')}</span>
);

type SelectProps = {
	label: string; value: string; options: { id: string; name: string }[]; disabled?: boolean;
	className?: string; children?: React.ReactNode; onChange: (value: string) => void;
};
const DeskSelect = ({ label, value, options, disabled, className = '', children, onChange }: SelectProps) => {
	const [ open, setOpen ] = useState(false);
	const ref = useRef<HTMLButtonElement>(null);
	const latest = useRef({ value, disabled, onChange });
	latest.current = { value, disabled, onChange };
	const current = options.find(option => option.id === value)?.name || value;

	// The menu component treats an empty id as "nothing selected".
	const toId = (id: string) => id || 'none';
	const show = () => {
		if (S.Menu.isOpen('select')) return;
		S.Menu.open('select', {
			element: ref.current,
			horizontal: I.MenuDirection.Left,
			offsetY: 4,
			onOpen: () => setOpen(true),
			onClose: () => {
				setOpen(false);
				ref.current?.focus();
			},
			data: {
				value: toId(value),
				options: options.map(option => ({ id: toId(option.id), name: option.name })),
				onSelect: (_, option) => {
					const next = option.id === 'none' ? '' : option.id;
					if (ref.current && !latest.current.disabled && (next !== latest.current.value)) latest.current.onChange(next);
				},
			},
		});
	};

	return (
		<button ref={ref} type="button" className={'deskSelect ' + className} disabled={disabled} aria-haspopup="menu" aria-expanded={open}
			aria-label={label + ': ' + (typeof children === 'string' ? children : current)} onClick={show}>
			{children || current}<Icon name="arrow/button" size={8} />
		</button>
	);
};

interface ParticipantProps {
	accountId: string;
	ticket: DeskTicket;
	canEdit: boolean;
	pending: boolean;
	onChange: (userId: string, add: boolean) => void;
}

const DeskParticipants = ({ accountId, ticket, canEdit, pending, onChange }: ParticipantProps) => {
	const [ members, setMembers ] = useState<DeskPerson[]>([]);
	const [ error, setError ] = useState('');
	const ids = ticket.participants || [];
	useEffect(() => {
		const controller = new AbortController();
		callDesk<DeskPerson[]>(accountId, { path: '/members' }, controller.signal)
			.then(({ data }) => setMembers(data.slice().sort((a, b) => a.name.localeCompare(b.name))))
			.catch(error => { if (!controller.signal.aborted) setError(error.message); });
		return () => controller.abort();
	}, [ accountId, ticket.id ]);


	const available = members.filter(person => (person.id !== ticket.author.id) && !ids.includes(person.id));
	if (!ids.length && (!canEdit || !available.length) && !error) return null;
	return (
		<>
			<span>{translate('marginDeskParticipants')}</span>
			<div className="deskPeople">
				{error ? <span role="alert">{error}</span> : null}
				{ids.map(id => {
					const name = members.find(person => person.id === id)?.name || translate('marginDeskMember');
					return <span className="deskProperty" key={id}>
						<span>{name}</span>
						{canEdit ? <button className="deskIconButton" type="button" disabled={pending}
							aria-label={translate('marginDeskRemoveMember') + ' · ' + name} onClick={() => onChange(id, false)}>
							<Icon name="common/close" size={14} />
						</button> : null}
					</span>;
				})}
				{canEdit && available.length ? <DeskSelect label={translate('marginDeskParticipants')} value=""
					disabled={pending} options={available} onChange={id => {
						const person = available.find(item => item.id === id);
						if (!person) return;
						S.Popup.open('confirm', { data: {
							title: person.name, text: translate('marginDeskMemberHint'),
							textConfirm: translate('marginDeskAddMember'), textCancel: translate('commonCancel'),
							onConfirm: () => onChange(person.id, true),
						} });
					}}>{translate('marginDeskAddMember')}</DeskSelect> : null}
			</div>
		</>
	);
};


const TicketLinks = ({ accountId, ticket, user, go }: Pick<Props, 'accountId' | 'user'> & {
	ticket: DeskTicket; go: (id: number) => void;
}) => {
	const [ links, setLinks ] = useState<DeskSummary[]>([]);
	const [ search, setSearch ] = useState<string>(null);
	const [ matches, setMatches ] = useState<DeskSummary[]>(null);
	const [ error, setError ] = useState('');
	const [ pending, setPending ] = useState(false);
	const path = '/tickets/' + ticket.id + '/links';
	const staff = user.role !== 'employee';
	const canEdit = staff || (ticket.author.id === user.id);
	const query = search?.trim();

	useEffect(() => {
		const controller = new AbortController();
		void callDesk<DeskSummary[]>(accountId, { path }, controller.signal)
			.then(({ data }) => setLinks(data))
			.catch(err => { if (!controller.signal.aborted) setError(err.message); });
		return () => controller.abort();
	}, [ accountId, path, ticket ]);

	useEffect(() => {
		if (query === undefined) return;
		const controller = new AbortController();
		const timer = window.setTimeout(() => {
			const q = /^\d+$/.test(query) ? 'SD-' + query : query;
			void callDesk<DeskSummary[]>(accountId, { path: '/tickets?q=' + encodeURIComponent(q) }, controller.signal)
				.then(({ data }) => setMatches(data.filter(item => (item.id !== ticket.id) && (staff || (item.author.id === user.id))
					&& !links.some(link => link.id === item.id)).slice(0, 6)))
				.catch(err => { if (!controller.signal.aborted) setError(err.message); });
		}, 200);
		return () => { controller.abort(); window.clearTimeout(timer); };
	}, [ accountId, query, links, ticket.id, staff, user.id ]);

	const change = async (ticketId: number, add: boolean) => {
		setPending(true);
		setError('');
		try {
			const { data } = await callDesk<DeskSummary[]>(accountId, { path, method: 'PATCH', body: { ticketId, add } });
			setLinks(data);
			setSearch(null);
		} catch (err) {
			setError(err.message);
		} finally {
			setPending(false);
		};
	};

	if (!canEdit && !links.length && !error) return null;
	return <section className="deskLinks">
		<div className="deskThreadHead">
			<h2>{translate('marginDeskLinks')}</h2>
			{canEdit ? <button type="button" className="deskQuietButton" aria-expanded={search !== null}
				onClick={() => { setMatches(null); setSearch(search === null ? '' : null); }}>
				{translate(search === null ? 'marginDeskLinkTicket' : 'commonCancel')}
			</button> : null}
		</div>
		{links.map(item => <div className="deskLinkItem" key={item.id}>
			<button type="button" onClick={() => go(item.id)}>{code(item.id)} · {item.title}</button>
			<Status status={item.status} />
			{canEdit && (staff || (item.author.id === user.id)) ? <button type="button" className="deskQuietButton" disabled={pending}
				onClick={() => void change(item.id, false)}>{translate('marginDeskUnlinkTicket')}</button> : null}
		</div>)}
		{search !== null && canEdit ? <>
			<div className="deskSearch"><Icon name="common/search" size={20} />
				<input type="search" autoFocus aria-label={translate('marginDeskFindTicket')} placeholder={translate('marginDeskFindTicket')}
					value={search} onChange={event => { setMatches(null); setSearch(event.target.value); }} />
			</div>
			{matches && !matches.length ? <p>{translate('marginDeskNoMatches')}</p> : null}
			{matches?.map(item => <button type="button" className="deskLinkResult" key={item.id} disabled={pending}
				onClick={() => void change(item.id, true)}>{code(item.id)} · {item.title}</button>)}
		</> : null}
		{error ? <div role="alert" className="deskError">{error}</div> : null}
	</section>;
};

const DeskWorkspace = ({ accountId, user, unread, needsReply = [], entry, id }: Props) => {
	const staff = user.role !== 'employee';
	const [ view, setView ] = useState<View>(staff ? 'open' : 'all');
	const [ query, setQuery ] = useState('');
	const [ unassigned, setUnassigned ] = useState(false);
	const [ status, setStatus ] = useState('');
	const [ rows, setRows ] = useState<DeskSummary[]>([]);
	const [ notices, setNotices ] = useState<DeskNotice[]>([]);
	const [ cursor, setCursor ] = useState<number>(null);
	const [ ticket, setTicket ] = useState<DeskTicket>(null);
	const [ team, setTeam ] = useState<DeskPerson[]>([]);
	// Keep the same request id after an ambiguous network failure, including a tab reload.
	const attempts = useRef(new Map<string, { payload: string; requestId: string }>());
	const submit = async (path: string, key: string, body: object, files: DraftFile[] = []) => {
		const storageKey = 'desk-pending:' + key;
		const payload = JSON.stringify(files.length ? [ body, files.map(item => item.key) ] : body);
		let attempt = attempts.current.get(key);
		try {
			attempt ||= JSON.parse(sessionStorage.getItem(storageKey) || 'null');
		} catch { /* Storage is optional. */ }
		if (attempt?.payload !== payload) {
			attempt = { payload, requestId: crypto.randomUUID() };
			attempts.current.set(key, attempt);
			try {
				sessionStorage.setItem(storageKey, JSON.stringify(attempt));
			} catch { /* Keep the in-memory receipt. */ }
		};
		const message = { ...body, requestId: attempt.requestId };
		let form: FormData;
		if (files.length) {
			form = new FormData();
			form.append('reply', JSON.stringify(message));
			for (const { file } of files) form.append('file', file);
		};
		const result = await callDesk<DeskTicket>(accountId, {
			path: form ? path + '/upload' : path, method: 'POST', body: form || message,
		});
		attempts.current.delete(key);
		try {
			sessionStorage.removeItem(storageKey);
		} catch { /* Storage is optional. */ }
		return result;
	};
	const ticketKey = JSON.stringify([ 'desk-ticket-v1', accountId, user.id ]);
	const readTicket = () => {
		if (hostedWeb) {
			try {
				const ticket = JSON.parse(sessionStorage.getItem(ticketKey) || 'null');
				if (Array.isArray(ticket?.parts) && [ ticket.title, ticket.description, ticket.queueId, ticket.priority ].every(value => typeof value === 'string')) {
					return ticket as ReturnType<typeof emptyTicket>;
				};
			} catch {
				// Fall back to an in-memory draft when tab storage is unavailable.
			};
		};
		return emptyTicket();
	};
	const [ drafts ] = useState(() => {
		const saved = sessionDrafts.get(user) || { ticket: readTicket(), replies: new Map<number, ReplyDrafts>() };
		sessionDrafts.set(user, saved);
		return saved;
	});
	const saveTicket = (changes?: Partial<ReturnType<typeof emptyTicket>>) => {
		drafts.ticket = changes ? { ...drafts.ticket, ...changes } : emptyTicket();
		if (!hostedWeb) return;
		try {
			if (changes) sessionStorage.setItem(ticketKey, JSON.stringify(drafts.ticket));
			else sessionStorage.removeItem(ticketKey);
		} catch {
			// The live draft remains available in memory.
		};
	};
	// One tab, one hosted account. Never hydrate a specialist's note in an employee session.
	const draftKey = (ticketId: number) => JSON.stringify([ 'desk-replies-v1', accountId, user.id, staff, ticketId ]);
	const readReplies = (ticketId: number): ReplyDrafts => {
		if (drafts.replies.has(ticketId)) return drafts.replies.get(ticketId);
		if (!hostedWeb || !ticketId) return {};
		try {
			const saved: ReplyDrafts = JSON.parse(sessionStorage.getItem(draftKey(ticketId)) || '{}');
			const restored: ReplyDrafts = {};
			for (const key of [ 'reply', 'note' ] as const) {
				if ((key === 'note') && !staff) continue;
				if ((typeof saved[key]?.body === 'string') && Array.isArray(saved[key].parts)) {
					restored[key] = { body: saved[key].body, parts: saved[key].parts };
				};
			};
			drafts.replies.set(ticketId, restored);
			return restored;
		} catch {
			return {};
		};
	};
	const saveReplies = (ticketId: number, next: ReplyDrafts) => {
		const hasContent = next.reply || next.note;
		if (hasContent) drafts.replies.set(ticketId, next);
		else drafts.replies.delete(ticketId);
		if (!hostedWeb) return;
		try {
			if (hasContent) sessionStorage.setItem(draftKey(ticketId), JSON.stringify(next, (key, value) => key === 'files' ? undefined : value));
			else sessionStorage.removeItem(draftKey(ticketId));
		} catch {
			// Keep the in-memory draft available when browser storage is disabled or full.
		};
	};
	const [ guide, setGuide ] = useState(false);
	const [ creating, setCreating ] = useState(false);
	useEffect(() => {
		setCreating(entry === 'new');
		setGuide(entry === 'help');
	}, [ entry ]);
	const editor = useRef<DeskBlockRef>(null);
	const composer = useRef<HTMLFormElement>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const [ draggingFiles, setDraggingFiles ] = useState(false);
	const [ sent, setSent ] = useState(0);
	const [ queues, setQueues ] = useState<DeskQueue[]>([]);
	const [ direction, setDirection ] = useState('');
	const [ newDirection, setNewDirection ] = useState(drafts.ticket.queueId);
	const activeQueues = queues.filter(item => item.active);
	const general = translate('marginDeskGeneral');
	const queueName = (id: string) => queues.find(item => item.id === id)?.name || general;
	const [ newPriority, setNewPriority ] = useState(drafts.ticket.priority);
	const [ mode, setMode ] = useState<ReplyMode>('reply');
	const [ replies, setReplies ] = useState<ReplyDrafts>(() => readReplies(id));
	const internal = mode === 'note';
	const draft = replies[mode] || emptyDraft();
	const files = draft.files || [];
	const [ listError, setListError ] = useState('');
	const [ readError, setReadError ] = useState('');
	const [ detailError, setDetailError ] = useState('');
	const [ pending, setPending ] = useState(false);
	const [ listLoading, setListLoading ] = useState(true);
	const [ detailLoading, setDetailLoading ] = useState(false);
	const [ listRevision, setListRevision ] = useState(0);
	const [ refresh, setRefresh ] = useState(0);
	const [ properties, setProperties ] = useState(true);
	const [ showActivity, setShowActivity ] = useState(false);
	const readerRef = useRef<HTMLDivElement>(null);
	const threadEnd = useRef<HTMLDivElement>(null);
	const [ staleDirectory, setStaleDirectory ] = useState(false);
	const scopeRef = useRef(0);
	const detailVersion = useRef(0);
	const currentId = useRef(id);
	currentId.current = id;
	const listEndpoint = view === 'notifications' ? '/notifications' : '/tickets';
	const isInbox = view === 'notifications';

	function queryParams (before?: number) {
		const params = new URLSearchParams();
		if (!isInbox) {
			if (query.trim()) params.set('q', query.trim());
			if (direction) params.set('queue', direction);
			if (status) params.set('status', status);
			if (unassigned && staff && (view === 'all')) params.set('unassigned', 'true');
			if (view === 'mine' && staff) params.set('mine', 'true');
			if (view === 'open') params.set('open', 'true');
			if (view === 'done') params.set('done', 'true');
		};
		if (before) params.set('before', String(before));
		return listEndpoint + '?' + params.toString();
	}

	async function loadList (signal?: AbortSignal, before?: number, count = 1) {
		const scope = ++scopeRef.current;
		try {
			const fetchPages = async <T,>() => {
				const items: T[] = [];
				let next = before;
				do {
					const reply = await callDesk<T[]>(accountId, { path: queryParams(next) }, signal);
					if (scope !== scopeRef.current) return;
					items.push(...(reply.data || []));
					next = reply.next;
				} while (next && (items.length < count));
				setCursor(next);
				return items;
			};
			if (isInbox) {
				const page = await fetchPages<DeskNotice>();
				if (page) setNotices(items => before ? items.concat(page) : page);
			} else {
				const page = await fetchPages<DeskSummary>();
				if (page) setRows(items => before ? items.concat(page) : page);
			};
			if (scope === scopeRef.current) setListError('');
		} catch (error) {
			if (!signal?.aborted && scope === scopeRef.current) setListError(error.message);
		} finally {
			if (!signal?.aborted && scope === scopeRef.current) setListLoading(false);
		};
	}

	useEffect(() => {
		const controller = new AbortController();
		scopeRef.current++;
		setListLoading(true);
		setCursor(null);
		setRows([]);
		setNotices([]);
		setListError('');
		const timeout = window.setTimeout(() => void loadList(controller.signal), query ? 200 : 0);
		return () => { controller.abort(); window.clearTimeout(timeout); };
	}, [ view, query, status, direction, staff, unassigned ]);

	useEffect(() => {
		const reload = () => setListRevision(count => count + 1);
		const timer = window.setInterval(reload, 20000);
		window.addEventListener('focus', reload);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener('focus', reload);
		};
	}, []);

	useEffect(() => {
		if (!listRevision && !unread) return;
		if (listLoading) return;
		void loadList(undefined, undefined, isInbox ? notices.length : rows.length);
	}, [ listRevision, unread ]);

	useEffect(() => {
		const controller = new AbortController();
		setStaleDirectory(false);
		const failed = () => {
			if (!controller.signal.aborted) setStaleDirectory(true);
		};
		void callDesk<DeskQueue[]>(accountId, { path: '/queues' }, controller.signal)
			.then(reply => setQueues(reply.data || [])).catch(failed);
		void callDesk<DeskPerson[]>(accountId, { path: '/staff' }, controller.signal)
			.then(reply => setTeam(reply.data || [])).catch(failed);
		return () => controller.abort();
	}, [ view, refresh, listRevision ]);

	useEffect(() => {
		setTicket(null);
		setReadError('');
		setDetailError('');
		setShowActivity(false);
		setMode('reply');
		setDraggingFiles(false);
		setReplies(readReplies(id));
		setDetailLoading(Boolean(id));
		readerRef.current?.scrollTo(0, 0);
	}, [ id ]);

	useEffect(() => {
		if (!id) return;
		const controller = new AbortController();
		const read = async () => {
			const version = ++detailVersion.current;
			try {
				const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets/' + id }, controller.signal);
				if (!controller.signal.aborted && (version === detailVersion.current)) {
					setTicket(data);
					setReadError('');
				};
			} catch (error) {
				if (!controller.signal.aborted && (version === detailVersion.current)) {
					if ([ 401, 403, 404 ].includes(error.status)) setTicket(null);
					setReadError(error.message);
				};
			} finally {
				if (!controller.signal.aborted) setDetailLoading(false);
			};
		};
		void read();
		return () => controller.abort();
	}, [ id, refresh, listRevision, unread ]);

	useEffect(() => {
		const last = ticket?.lastUnreadNotice;
		if (!last || creating || (ticket.id !== id)) return;
		const end = threadEnd.current;
		if (!end || !readerRef.current) return;
		let visible = false;
		const observer = new IntersectionObserver(([ entry ]) => {
			visible = entry.isIntersecting;
			acknowledge();
		}, { root: readerRef.current });
		const acknowledge = () => {
			if (document.hidden || !visible) return;
			observer.disconnect();
			document.removeEventListener('visibilitychange', acknowledge);
			void callDesk(accountId, { path: '/notifications/' + last + '?through=true', method: 'PATCH' })
				.then(() => setListRevision(count => count + 1))
				.catch(error => setListError(error.message));
		};
		document.addEventListener('visibilitychange', acknowledge);
		observer.observe(end);
		return () => {
			observer.disconnect();
			document.removeEventListener('visibilitychange', acknowledge);
		};
	}, [ accountId, ticket?.lastUnreadNotice, creating, id ]);

	useEffect(() => {
		if (!staff && view === 'mine') setView('all');
	}, [ staff, view ]);

	const selectView = (next: View) => {
		setStatus('');
		setUnassigned(false);
		setView(next);
	};
	const go = (target?: number) => {
		setGuide(false);
		setDetailError('');
		setCreating(false);
		U.Router.go('/main/service-desk' + (target ? '/' + target : ''), {});
	};
	const changeDraft = (value: Partial<Draft>) => {
		const existing = drafts.replies.get(id);
		const next = { ...existing, [mode]: { ...(existing?.[mode] || emptyDraft()), ...value } };
		saveReplies(id, next);
		setReplies(next);
	};
	const attachButton = (
		<button className="deskIconButton" type="button" title={translate('marginDeskAttach')} aria-label={translate('marginDeskAttach')}
			disabled={pending} onMouseDown={e => e.preventDefault()} onClick={() => editor.current?.attach()}><Icon name="common/link" /></button>
	);
	const addFiles = (selected: FileList) => {
		if (pending || !selected?.length) return;
		const incoming = Array.from(selected);
		if (incoming.some(file => !file.size)) return setDetailError(translate('marginDeskEmptyFile'));
		const total = files.reduce((size, item) => size + item.file.size, 0) + incoming.reduce((size, file) => size + file.size, 0);
		if ((files.length + incoming.length > MAX_REPLY_FILES) || (total > MAX_REPLY_FILE_BYTES)) {
			return setDetailError(translate('marginDeskFileLimit'));
		};
		changeDraft({ files: [ ...files, ...incoming.map(file => ({ key: crypto.randomUUID(), file })) ] });
		setDetailError('');
	};
	const downloadAttachment = async (ticketId: number, file: DeskAttachment) => {
		try {
			const { data } = await callDesk<Blob>(accountId, { path: `/tickets/${ticketId}/files/${file.id}`, responseType: 'blob' });
			const url = URL.createObjectURL(data);
			const link = document.createElement('a');
			link.href = url;
			link.download = file.name;
			link.click();
			window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
		} catch (error) {
			if ((error.name !== 'AbortError') && (currentId.current === ticketId)) setDetailError(error.message);
		};
	};
	const mutate = async (action: () => Promise<void>) => {
		if (pending) return;
		setPending(true);
		setDetailError('');
		try {
			await action();
		} catch (error) {
			if ((error.name !== 'AbortError') && (currentId.current === id)) {
				setDetailError(error.message);
			};
		} finally {
			setPending(false);
		};
	};
	const changeParticipant = (userId: string, add: boolean) => {
		const target = ticket.id;
		if (currentId.current !== target) return;
		void mutate(async () => {
			const { data } = await callDesk<DeskTicket>(accountId, {
				path: '/tickets/' + target + '/participants', method: 'PATCH', body: { userId, add },
			});
			if (currentId.current === target) {
				detailVersion.current++;
				setTicket(data);
			};
			setListRevision(value => value + 1);
		});
	};
	const update = (values: Record<string, unknown>) => {
		void mutate(async () => {
			const target = ticket.id;
			const { data } = await callDesk<DeskTicket>(accountId, {
				path: '/tickets/' + target, method: 'PATCH', body: { ...values, revision: ticket.revision },
			});
			if (currentId.current === target) {
				detailVersion.current++;
				setTicket(data);
			};
			setListRevision(value => value + 1);
		});
	};

	const authorName = (value: string) => {
		if (!value) return translate('marginDeskUnassigned');
		return team.find(person => person.id === value)?.name || translate('marginDeskUnknownStaff');
	};
	const visible = ticket?.id === id ? ticket : null;
	const canReply = visible && (visible.status !== 'closed');
	const canDropFiles = window.isWebVersion && canReply && !creating && !pending;
	const canStart = visible?.allowedStatuses.includes('in_progress');
	const mine = visible?.assignee === user.id;
	const completed = visible?.status === 'done';
	const canClaim = staff && visible && !visible.assignee && !completed && (visible.status !== 'closed');
	const transitions = visible?.allowedStatuses || [];
	const filtered = query.trim() || direction || status || unassigned || (view !== 'all');
	const statuses = deskStatuses.filter(value => {
		const finished = (value === 'closed') || (value === 'done');
		if (view === 'done') return finished;
		if (view === 'open') return !finished;
		return !unassigned || !finished;
	});
	const startTicket = () => {
		setGuide(false);
		setDetailError('');
		setNewDirection(drafts.ticket.queueId);
		setNewPriority(drafts.ticket.priority);
		U.Router.go('/main/service-desk/new', {});
		readerRef.current?.scrollTo(0, 0);
	};
	const queue = useQueueLayout(accountId);
	const cn = [ 'marginDesk', id || creating || guide ? 'withDetail' : '' ];
	if (queue.collapsed) cn.push('queueCollapsed');
	const views: { id: string; icon: string; label: string; active: boolean; select: () => void }[] = [
		...(staff ? [ { id: 'open', icon: 'type/file-tray-full', label: 'marginDeskOpen', active: view === 'open', select: () => selectView('open') } ] : []),
		{ id: 'all', icon: 'type/ticket', label: staff ? 'marginDeskAll' : 'marginDeskMyTickets',
			active: (view === 'all') && !unassigned, select: () => selectView('all') },
		...(staff ? [
			{ id: 'unassigned', icon: 'type/person-add', label: 'marginDeskUnclaimed',
				active: (view === 'all') && unassigned, select: () => { selectView('all'); setUnassigned(true); } },
			{ id: 'mine', icon: 'type/person-circle', label: 'marginDeskAssignedToMe', active: view === 'mine', select: () => selectView('mine') },
		] : []),
		{ id: 'done', icon: 'type/checkmark-circle', label: 'marginDeskCompleted', active: view === 'done', select: () => selectView('done') },
		{ id: 'notifications', icon: 'menu/help/bell', label: 'marginDeskNotifications', active: isInbox, select: () => selectView('notifications') },
	];
	const settingsLabel = translate(user.role === 'admin' ? 'marginDeskUsers' : 'commonAppSettings');
	const error = creating ? detailError : detailError || readError;
	const hasDraft = !!draft.body.trim() || !!files.length;
	const replyHint = staff ? 'marginDeskStaffReply' : 'marginDeskReply';
	const changeStatus = (status: string) => {
		if ((status === 'done' || status === 'waiting_response') && (replies.reply?.body.trim() || replies.reply?.files?.length)) {
			setDetailError(translate('marginDeskSendFirst'));
			return;
		};
		update({ status, ...((status === 'in_progress') && !visible.assignee ? { assignee: user.id } : {}) });
	};
	const toggleRef = useRef<HTMLButtonElement>(null);
	const queueLabel = translate(queue.collapsed ? 'marginDeskShowQueue' : 'marginDeskHideQueue');
	const queueToggle = (
		<button className="deskIconButton deskQueueToggle" type="button" title={queueLabel} aria-label={queueLabel}
			ref={toggleRef} aria-expanded={!queue.collapsed} aria-controls="deskQueue" onClick={() => {
				queue.toggle();
				window.requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }));
			}}>
			<Icon name="widget/sidebarToggle" />
		</button>
	);
	const vaultToggle = (
		<button className="deskIconButton deskVaultToggle" type="button" title={translate('marginDeskChannels')} aria-label={translate('marginDeskChannels')}
			onClick={() => sidebar.toggle(I.SidebarPanel.Left)}><Icon name="widget/vaultToggle" /></button>
	);

	return (
		<div className={cn.join(' ')} ref={queue.container}>
			<section id="deskQueue" className="deskQueue" style={{ flexBasis: queue.width }} aria-label={translate('marginDeskQueue')}>
				<div className="deskQueueBar">
					{vaultToggle}
					<button className="deskQuietButton" type="button" onClick={() => { U.Router.go('/main/service-desk/help', {}); }}>{translate('marginDeskGuide')}</button>
					<button className="deskIconButton deskSettings" type="button" title={settingsLabel} aria-label={settingsLabel}
						onClick={() => Action.openSettings('serviceDesk', '')}><Icon name="header/settings" /></button>
					{!queue.collapsed ? queueToggle : null}
				</div>
				<div className="deskQueueBody">
					<div className="deskQueueHead">
						<h2>{translate('marginDeskTitle')}</h2>
						<button className="button dark size28" type="button" onClick={startTicket} disabled={creating || pending}>
							<Icon name="plus/menu" size={16} />{translate('marginDeskNew')}
						</button>
					</div>
					{needsReply.length ? <div className="deskUrgent" role="status">
						<strong>{translate('marginDeskReplyNeeded')}</strong>
						{needsReply.map(item => <button key={item.id} type="button" onClick={() => go(item.id)}>
							{code(item.id)} · {item.title}
						</button>)}
					</div> : null}
					<div className="deskViews">
						{views.map(item => (
							<button key={item.id} type="button" aria-pressed={item.active} onClick={item.select}>
								<Icon name={item.icon} size={16} />
								<span>{translate(item.label)}</span>
								{(item.id === 'notifications') && unread ? <span className="deskBadge" aria-label={translate('marginDeskUnread') + ': ' + unread}>{unread > 99 ? '99+' : unread}</span> : null}
							</button>
						))}
					</div>
					{!isInbox ? <div className="deskFilters">
						<div className="deskSearch"><Icon name="common/search" size={20} /><input value={query} onChange={event => setQuery(event.target.value)} type="search"
							aria-label={translate('marginDeskSearch')} placeholder={translate('marginDeskSearch')} /></div>
						{queues.length ? <DeskSelect className="deskStatusFilter" label={translate('marginDeskDirection')} value={direction} onChange={setDirection}
							options={[ { id: '', name: translate('marginDeskAllDirections') }, { id: 'general', name: general }, ...queues ]} /> : null}
						<DeskSelect className="deskStatusFilter" label={translate('marginDeskStatus')} value={status} onChange={setStatus}
							options={[ { id: '', name: translate('marginDeskAnyStatus') }, ...statuses.map(value => ({ id: value, name: statusName(value) })) ]} />
					</div> : null}
					<div className="deskList">
						{staleDirectory ? <div className="deskNotice deskError" role="alert">
							{translate('marginDeskStaleDirectory')}
							<button type="button" className="button blank size28" onClick={() => setRefresh(count => count + 1)}>{translate('marginDeskRefresh')}</button>
						</div> : null}
						{listError ? <div className="deskEmpty" role="alert">{listError}<button type="button" className="button blank size28" onClick={() => void loadList()}>{translate('marginDeskRefresh')}</button></div> : null}
						{listLoading ? <Loader /> : null}
						{!listLoading && !listError && !(isInbox ? notices.length : rows.length) ?
							<div className="deskEmpty">
								{translate(isInbox ? 'marginDeskNoNotifications' : filtered ? 'marginDeskNoMatches' : 'marginDeskNoTickets')}
								{!isInbox && filtered ? <button className="button blank size28" type="button" onClick={() => {
									selectView('all');
									setDirection('');
									setQuery('');
								}}>{translate('marginDeskReset')}</button> : null}
							</div> : null}
						{isInbox ? notices.map(notice => (
							<button type="button" className={'deskRow' + (notice.read ? '' : ' isUnread') + (notice.urgent ? ' isUrgent' : '')} key={notice.id} onClick={() => go(notice.ticketId)}>
								<strong>{notice.title || noticeText(notice)}</strong>
								<time title={displayDate(notice.createdAt)}>{shortDate(notice.createdAt)}</time>
								<span className="deskRowMeta">{code(notice.ticketId)}{notice.title ? ' · ' + noticeText(notice) : ''}</span>
							</button>
						)) : rows.map(row => (
							<button type="button" className="deskRow" key={row.id} aria-current={!creating && (row.id === id)} onClick={() => go(row.id)}>
								<strong title={row.title}>{row.title}</strong>
								<time title={displayDate(row.updatedAt)}>{shortDate(row.updatedAt)}</time>
								<span className="deskRowMeta">
									<Status status={row.status} />
									{staff && [ 'high', 'critical' ].includes(row.priority) ? <span className={'deskPriority ' + row.priority}>
										{priorityName(row.priority)}
									</span> : null}
									{row.queueId && queues.length && !direction ? <span className="deskRowDirection" title={queueName(row.queueId)}>
										{queueName(row.queueId)}
									</span> : null}
									<span className="deskOwner">{code(row.id)}</span>
								</span>
								{staff ? <span className="deskRowPeople">
									<span title={translate('marginDeskAuthor')}>{row.author.name}</span>
									<Icon name="arrow/chevron" size={12} />
									<span title={translate('marginDeskAssignee')}>{authorName(row.assignee)}</span>
								</span> : null}
							</button>
						))}
						{cursor ? <button className="button blank size28 deskMore" type="button" disabled={listLoading}
							onClick={() => { setListLoading(true); void loadList(undefined, cursor); }}>{translate('marginDeskMore')}</button> : null}
					</div>
				</div>
			</section>
			<div className="deskQueueResize" {...queue.separator} />
			<section className="deskReader" aria-label={translate('marginDeskTicket')}
				onDragOverCapture={event => {
					if (!window.isWebVersion || !event.dataTransfer.types.includes('Files')) return;
					event.preventDefault();
					event.stopPropagation();
					event.dataTransfer.dropEffect = canDropFiles ? 'copy' : 'none';
					if (canDropFiles && !draggingFiles) setDraggingFiles(true);
				}}
				onDragLeave={event => {
					if (draggingFiles && !event.currentTarget.contains(event.relatedTarget as Node)) setDraggingFiles(false);
				}}
				onDropCapture={event => {
					if (!window.isWebVersion || !event.dataTransfer.types.includes('Files')) return;
					event.preventDefault();
					event.stopPropagation();
					setDraggingFiles(false);
					if (canDropFiles) addFiles(event.dataTransfer.files);
				}}>
				<div className="deskReaderBar">
					<div className="deskReaderNav">
						{queue.collapsed ? queueToggle : null}
						{vaultToggle}
						<button className="deskIconButton deskBack" type="button" title={translate('marginDeskBack')} aria-label={translate('marginDeskBack')} onClick={() => go()}>
							<Icon name="arrow/chevron" />
						</button>
					</div>
					{creating || id ? <div className="deskReaderPath">
						<Icon name="type/ticket" size={16} />
						<span>{creating ? translate('marginDeskNew') : code(id)}</span>
					</div> : null}
					{visible && !creating ? <div className="deskReaderActions">

						{canClaim || (mine && canStart && (visible.status !== 'closed')) ?
							<button type="button" className="button black size28" disabled={pending}
								onClick={() => update({ assignee: user.id, ...(canStart ? { status: 'in_progress' } : {}) })}>
								{translate(visible.assignee ? 'marginDeskStart' : 'marginDeskAssignSelf')}
							</button> : null}
						{completed && (staff || (visible.author.id === user.id)) ? <>
							<button type="button" className="button blank size28" disabled={pending} onClick={() => update({ status: 'waiting_support' })}>
								{translate('marginDeskReopen')}
							</button>
						</> : null}
					</div> : null}
				</div>
				<div className="deskReaderScroll" ref={readerRef}>
					{!creating && detailLoading ? <Loader /> : null}
					{!id && !creating ? <div className="deskPage deskGuide">
						<div className="deskBrand" />
						<h1 className="deskTitle">{translate('marginDeskTitle')}</h1>
						<p>{translate(staff ? 'marginDeskStaffIntro' : 'marginDeskGuideIntro')}</p>
						<button type="button" className="button black size32" onClick={startTicket}>{translate('marginDeskNew')}</button>
						<h2>{translate('marginDeskGuide')}</h2>
						{[ 'Request', 'Team', 'Document', ...(staff ? [ 'Staff' ] : []), ...(user.role === 'admin' ? [ 'Admin' ] : []) ].map(step =>
							<details key={step}>
								<summary>{translate('marginDeskGuide' + step)}</summary>
								<p>{translate('marginDeskGuide' + step + 'Hint')}</p>
								{step === 'Admin' ? <button type="button" className="button blank size28" onClick={() => Action.openSettings('serviceDesk', '')}>{settingsLabel}</button> : null}
							</details>
						)}
					</div> : null}
					{creating ? <form className="deskPage deskNewTicket" onSubmit={event => {
						event.preventDefault();
						const { title, description, parts, priority } = drafts.ticket;
						const content = messageContent(parts);
						const error = contentError(description, content.documents);
						if (error) return setDetailError(error);
						if (!title.trim() || !description.trim()) {
							setDetailError(translate(!title.trim() ? 'marginDeskMissingTitle' : 'marginDeskMissingDescription'));
							if (title.trim()) editor.current?.focus();
							return;
						};
						void mutate(async () => {
							const { data } = await submit('/tickets', ticketKey, {
								title, description, ...content, priority, queueId: newDirection || undefined,
							});
							saveTicket();
							selectView('all');
							setDirection('');
							setQuery('');
							go(data.id);
							setListRevision(count => count + 1);
						});
					}}>
						<label className="deskFieldLabel" htmlFor="deskNewTitle">{translate('marginDeskSubject')}</label>
						<textarea id="deskNewTitle" className="deskTitle" rows={1} disabled={pending} name="title" defaultValue={drafts.ticket.title} aria-label={translate('marginDeskSubject')}
							onKeyDown={event => {
								if ((event.key === 'Enter') && !event.nativeEvent.isComposing) {
									event.preventDefault();
									editor.current?.focus();
								};
							}}
							onChange={event => saveTicket({ title: event.target.value })} placeholder={translate('marginDeskSubjectHint')} autoFocus maxLength={160} required />
						<div className="deskProperties">
							{activeQueues.length || newDirection ? <span className="deskProperty">{translate('marginDeskDirection')}
								<DeskSelect label={translate('marginDeskDirection')} value={newDirection} disabled={pending}
									options={[ { id: '', name: general }, ...activeQueues ]}
									onChange={value => { saveTicket({ queueId: value }); setNewDirection(value); }}>
									{newDirection && !activeQueues.some(item => item.id === newDirection) ? translate('marginDeskArchived') : queueName(newDirection)}
								</DeskSelect>
							</span> : null}
							<span className="deskProperty">{translate('marginDeskPriority')}
								<DeskSelect label={translate('marginDeskPriority')} value={newPriority} disabled={pending} options={priorityOptions()}
									onChange={value => { saveTicket({ priority: value }); setNewPriority(value); }}>
									<span className={'deskPriority ' + newPriority}>{priorityName(newPriority)}</span>
								</DeskSelect>
							</span>
						</div>
						<div className="deskFieldLabel">{translate('marginDeskDescription')}</div>
						<DeskBlocks ref={editor} parts={drafts.ticket.parts} placeholder={translate('marginDeskDescriptionHint')} disabled={pending}
							onChange={(parts, description) => saveTicket({ parts, description })} />
						<div className="deskActions">
							<button className="deskQuietButton" type="button" disabled={pending} onMouseDown={e => e.preventDefault()}
								onClick={() => editor.current?.attach()}><Icon name="type/attach" />{translate('marginDeskAttachArticle')}</button>
							<button className="button black size28" type="submit" disabled={pending || (!!newDirection && !activeQueues.some(item => item.id === newDirection))}>{translate('marginDeskSubmit')}</button>
							<button type="button" className="button blank size28" disabled={pending} onClick={() => {
								saveTicket();
								if (entry === 'new') go();
								else setCreating(false);
								setDetailError('');
							}}>{translate('commonCancel')}</button>
						</div>
					</form> : null}
					{visible && !creating ? <article className="deskPage deskArticle" key={visible.id}>
						<h1 className="deskTitle">{visible.title}</h1>
						<div className="deskStateRow">
							<div className={'deskState ' + visible.status}>
								{!completed && transitions.length ? <DeskSelect label={translate('marginDeskStatus')} value={visible.status} disabled={pending} onChange={changeStatus}
									options={[ visible.status, ...transitions ].map(value => ({ id: value, name: statusName(value) }))}>
									{statusName(visible.status)}
								</DeskSelect> : statusName(visible.status)}
							</div>
							<button type="button" className="deskQuietButton" aria-expanded={properties} onClick={() => setProperties(!properties)}>
								<Icon name="arrow/chevron" size={12} />{translate(properties ? 'marginDeskHideProperties' : 'marginDeskProperties')}
							</button>
						</div>
						{visible.closesAt ? <p className="deskDeadline">{translate('marginDeskCloseAt')} · {displayDate(visible.closesAt)}. {translate('marginDeskFinalClose')}</p> : null}
						{(visible.status === 'waiting_response') && (visible.author.id === user.id) ?
							<div className="deskUrgent" role="alert">{translate('marginDeskReplyNeeded')}</div> : null}
						{properties ? <div className="deskDetails" role="group" aria-label={translate('marginDeskProperties')}>
							<span>{translate('marginDeskAssignee')}</span>
							{staff && canReply ? <DeskSelect label={translate('marginDeskAssignee')} value={visible.assignee || ''} disabled={pending} onChange={value => {
								if (!visible.assignee || mine) return update({ assignee: value });
								S.Popup.open('confirm', { data: {
									title: translate('marginDeskReassign'),
									text: authorName(visible.assignee) + ' → ' + authorName(value),
									textConfirm: translate('marginDeskChangeAssignee'), textCancel: translate('commonCancel'),
									onConfirm: () => update({ assignee: value }),
								} });
							}}
								options={[ { id: '', name: translate('marginDeskUnassigned') }, ...team ]}>{authorName(visible.assignee)}</DeskSelect> :
								<strong>{authorName(visible.assignee)}</strong>}
							<span>{translate('marginDeskPriority')}</span>
							{staff && canReply ? <DeskSelect label={translate('marginDeskPriority')} value={visible.priority} disabled={pending} onChange={value => update({ priority: value })}
								options={priorityOptions()}><span className={'deskPriority ' + visible.priority}>{priorityName(visible.priority)}</span></DeskSelect> :
								<strong className={'deskPriority ' + visible.priority}>{priorityName(visible.priority)}</strong>}
							{queues.length ? <><span>{translate('marginDeskDirection')}</span><strong>{queueName(visible.queueId)}</strong></> : null}
							<span>{translate('marginDeskAuthor')}</span><strong>{visible.author.name}</strong>
							<DeskParticipants accountId={accountId} ticket={visible} canEdit={staff || (visible.author.id === user.id)}
								pending={pending} onChange={changeParticipant} />
							<span>{translate('marginDeskCreatedAt')}</span><time>{displayDate(visible.createdAt)}</time>
						</div> : null}
						<div className="deskDescription">{visible.parts?.length ? <DeskBlocks key={visible.id} parts={visible.parts} documents={visible.documents} /> : <>
							<DeskText text={visible.description} />
							{visible.documents?.map((document, index) => <DeskDocumentLink key={index} document={document} />)}
						</>}
						</div>
						<TicketLinks accountId={accountId} ticket={visible} user={user} go={go} />
						<section className="deskThread">
							<div className="deskThreadHead"><h2>{translate('marginDeskConversation')}</h2>
								<button className="deskQuietButton" type="button" aria-pressed={showActivity} onClick={() => setShowActivity(value => !value)}>
									<Icon name="common/clock" size={16} />{translate('marginDeskActivity')}
								</button>
							</div>
							{showActivity ? <div className="deskActivity">
								{visible.events.length ? visible.events.map((event, index) => <div key={index}>
									<time>{displayDate(event.createdAt)}</time> <strong>{event.actor.name}</strong>
									{event.status ? ' · ' + statusName(event.status) : ''}
									{event.priority ? ' · ' + translate('marginDeskPriority') + ': ' + priorityName(event.priority) : ''}
									{'assignee' in event && event.assignee !== null ? ' · ' + translate('marginDeskAssignee') + ': ' + authorName(event.assignee) : ''}
								</div>) : translate('marginDeskNoChanges')}
							</div> : null}
							{visible.replies.map((reply, index) => {
								const replyClasses = [ 'deskReply' ];
								if (reply.author.id === user.id) replyClasses.push('isOwn');
								if (reply.internal) replyClasses.push('isInternal');

								return <div className={replyClasses.join(' ')} key={index}>
									<div className="deskReplyMeta"><Avatar name={reply.author.name} /><strong>{reply.author.name}</strong><time>{displayDate(reply.createdAt)}</time>
										{reply.internal ? <span className="deskInternalLabel"><Icon name="common/lock" size={14} />{translate('marginDeskInternal')}</span> : null}</div>
									<div className="deskReplyContent">
										{reply.parts?.length ? <DeskBlocks parts={reply.parts} documents={reply.documents} /> : <>
										{reply.body ? <DeskText text={reply.body} /> : null}
										{reply.documents.map((document, idx) => <DeskDocumentLink key={document.spaceId + '/' + document.id + '/' + idx} document={document} />)}
										</>}
										{window.isWebVersion && !!reply.attachments?.length ? <ul className="deskFiles">
											{reply.attachments.map(file => <li key={file.id}>
												<button className="deskFile" type="button" onClick={() => void downloadAttachment(visible.id, file)}>
													<Icon name="common/download" size={16} /><span>{file.name}</span>
												</button>
											</li>)}
										</ul> : null}
									</div>
								</div>;
							})}
						</section>
						<div ref={threadEnd} aria-hidden="true" />
					</article> : null}
				</div>
				{error || (canReply && !creating) ? <div className="deskReaderFooter">
					{error ? <div className="deskNotice deskError" role="alert"><span>{error}</span>
						{!creating ? <button type="button" className="button blank size28" onClick={() => {
							setDetailError('');
							setRefresh(count => count + 1);
						}}>{translate('marginDeskRefresh')}</button> : null}
					</div> : null}
					{canReply && !creating ? <form ref={composer} className="deskComposer" onSubmit={event => {
						event.preventDefault();
						const target = visible.id;
						if (pending || !hasDraft || (internal && !staff)) return;
						const content = messageContent(draft.parts);
						const error = contentError(draft.body, content.documents);
						if (error) return setDetailError(error);
						void mutate(async () => {
							const { data } = await submit('/tickets/' + target + '/replies', draftKey(target) + mode, {
								body: draft.body, ...content, internal,
							}, files);
							const remaining = { ...drafts.replies.get(target) };
							delete remaining[mode];
							saveReplies(target, remaining);
							if (currentId.current === target) {
								detailVersion.current++;
								setTicket(data);
								setReplies(remaining);
								setSent(value => value + 1);
								requestAnimationFrame(() => { if (readerRef.current) readerRef.current.scrollTop = readerRef.current.scrollHeight; });
							};
							setListRevision(count => count + 1);
						});
					}}>
						<fieldset className={'deskComposerInner' + (internal ? ' isInternal' : '') + (draggingFiles && canDropFiles ? ' isFileDrop' : '')} disabled={pending}>
							{staff ? <div className="deskReplyModes" role="group" aria-label={translate('marginDeskReplyMode')}>
								<button type="button" aria-pressed={!internal} onClick={() => setMode('reply')}>
									{translate('marginDeskPublicReply')}
								</button>
								<button type="button" aria-pressed={internal} onClick={() => setMode('note')}>
									<Icon name="common/lock" size={14} />{translate('marginDeskNote')}
								</button>
							</div> : null}
							<DeskBlocks ref={editor} key={visible.id + '-' + mode + '-' + sent} parts={draft.parts} disabled={pending}
								placeholder={translate(internal ? 'marginDeskPrivateHint' : replyHint)}
								onChange={(parts, body) => changeDraft({ parts, body })}
								onSubmit={() => composer.current?.requestSubmit()} />
							{draggingFiles && canDropFiles ? <p className="deskDropHint">{translate('marginDeskDropFiles')}</p> : null}
							{files.length ? <ul className="deskFiles">{files.map(({ key, file }) => <li key={key}>
								<div className="deskFile"><Icon name="type/attach" size={16} /><span>{file.name}</span></div>
								<button className="deskIconButton" type="button" title={translate('commonDelete')}
									aria-label={`${translate('commonDelete')} ${file.name}`} onClick={() => changeDraft({ files: files.filter(item => item.key !== key) })}>
									<Icon name="common/close" size={16} />
								</button>
							</li>)}</ul> : null}
							<div className="deskComposerRow">
								{window.isWebVersion ? <>
									<input type="file" multiple hidden ref={fileInput} onChange={event => {
										addFiles(event.currentTarget.files);
										event.currentTarget.value = '';
									}} />
									<button className="deskIconButton" type="button" title={translate('marginDeskAttachFiles')}
										aria-label={translate('marginDeskAttachFiles')} onClick={() => fileInput.current?.click()}><Icon name="type/attach" /></button>
								</> : null}
								{attachButton}
								{internal ? <span className="deskNoteVisibility">{translate('marginDeskInternal')}</span> : null}
								<div className="deskComposerActions">
									<button className="button black size28" type="submit" disabled={!hasDraft}>
										{translate(internal ? 'marginDeskAddNote' : 'marginDeskSend')}
									</button>
								</div>
							</div>
						</fieldset>
					</form> : null}
				</div> : null}
			</section>
		</div>
	);
};

export default DeskWorkspace;
