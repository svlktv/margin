import React, { useEffect, useRef, useState } from 'react';
import { Icon, Loader } from 'Component';
import * as I from 'Interface';
import { callDesk, noticeText } from 'Lib/serviceDesk';
import { deskPriorities, deskStatuses, type DeskPart, type DeskNotice, type DeskPerson,
	type DeskSummary, type DeskTicket, type DeskUser } from 'Lib/serviceDeskProtocol';
import { DeskDocumentLink, DeskText } from './documents';
import { DeskBlocks, messageContent, type DeskBlockRef } from './blocks';

type View = 'all' | 'mine' | 'done' | 'notifications';
type Draft = { body: string; parts: DeskPart[] };
type ReplyMode = 'reply' | 'note';
type ReplyDrafts = Partial<Record<ReplyMode, Draft>>;
type Props = { accountId: string; user: DeskUser; unread: number; id?: number };
const emptyTicket = () => ({ title: '', description: '', parts: [] as DeskPart[], priority: 'normal' });
const emptyDraft = (): Draft => ({ body: '', parts: [] });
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


const DeskWorkspace = ({ accountId, user, unread, id }: Props) => {
	const staff = user.role !== 'employee';
	const [ view, setView ] = useState<View>('all');
	const [ query, setQuery ] = useState('');
	const [ unassigned, setUnassigned ] = useState(false);
	const [ status, setStatus ] = useState('');
	const [ rows, setRows ] = useState<DeskSummary[]>([]);
	const [ notices, setNotices ] = useState<DeskNotice[]>([]);
	const [ cursor, setCursor ] = useState<number>(null);
	const [ ticket, setTicket ] = useState<DeskTicket>(null);
	const [ team, setTeam ] = useState<DeskPerson[]>([]);
	const [ drafts ] = useState(() => {
		const saved = sessionDrafts.get(user) || { ticket: emptyTicket(), replies: new Map<number, ReplyDrafts>() };
		sessionDrafts.set(user, saved);
		return saved;
	});
	const [ guide, setGuide ] = useState(false);
	const [ creating, setCreating ] = useState(false);
	const editor = useRef<DeskBlockRef>(null);
	const composer = useRef<HTMLFormElement>(null);
	const [ sent, setSent ] = useState(0);
	const [ newPriority, setNewPriority ] = useState(drafts.ticket.priority);
	const [ mode, setMode ] = useState<ReplyMode>('reply');
	const [ replies, setReplies ] = useState<ReplyDrafts>(() => drafts.replies.get(id) || {});
	const internal = mode === 'note';
	const draft = replies[mode] || emptyDraft();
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
			if (status) params.set('status', status);
			if (unassigned && staff && (view === 'all')) params.set('unassigned', 'true');
			if (view === 'mine' && staff) params.set('mine', 'true');
			if (view === 'done') params.set('done', 'true');
		};
		if (before) params.set('before', String(before));
		return listEndpoint + '?' + params.toString();
	}

	async function loadList (signal?: AbortSignal, before?: number) {
		const scope = ++scopeRef.current;
		try {
			if (isInbox) {
				const reply = await callDesk<DeskNotice[]>(accountId, { path: queryParams(before) }, signal);
				if (scope !== scopeRef.current) return;
				setNotices(items => before ? items.concat(reply.data || []) : reply.data || []);
				setCursor(reply.next);
			} else {
				const reply = await callDesk<DeskSummary[]>(accountId, { path: queryParams(before) }, signal);
				if (scope !== scopeRef.current) return;
				setRows(items => before ? items.concat(reply.data || []) : reply.data || []);
				setCursor(reply.next);
			};
			setListError('');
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
	}, [ view, query, status, staff, unassigned ]);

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
		if (listLoading || (rows.length > 35) || (notices.length > 100)) return;
		void loadList();
	}, [ listRevision, unread ]);

	useEffect(() => {
		const controller = new AbortController();
		void callDesk<DeskPerson[]>(accountId, { path: '/staff' }, controller.signal)
			.then(reply => setTeam(reply.data || [])).catch(() => {});
		return () => controller.abort();
	}, [ view, refresh, listRevision ]);

	useEffect(() => {
		setTicket(null);
		setReadError('');
		setDetailError('');
		setShowActivity(false);
		setMode('reply');
		setReplies(drafts.replies.get(id) || {});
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
	const changeDraft = (value: Draft) => {
		const next = { ...drafts.replies.get(id), [mode]: value };
		drafts.replies.set(id, next);
		setReplies(next);
	};
	const attachButton = (
		<button className="deskIconButton" type="button" title={translate('marginDeskAttach')} aria-label={translate('marginDeskAttach')}
			disabled={pending} onMouseDown={e => e.preventDefault()} onClick={() => editor.current?.attach()}><Icon name="type/attach" /></button>
	);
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
	const readNotice = (notice: DeskNotice) => {
		go(notice.ticketId);
		if (notice.read) return;
		void callDesk(accountId, { path: '/notifications/' + notice.id, method: 'PATCH' })
			.then(() => setListRevision(count => count + 1)).catch(error => setListError(error.message));
	};
	const authorName = (value: string) => {
		if (!value) return translate('marginDeskUnassigned');
		return team.find(person => person.id === value)?.name || translate('marginDeskUnknownStaff');
	};
	const visible = ticket?.id === id ? ticket : null;
	const canReply = visible && (visible.status !== 'closed');
	const canStart = visible?.allowedStatuses.includes('in_progress');
	const mine = visible?.assignee === user.id;
	const completed = visible?.status === 'done';
	const canClaim = staff && visible && !visible.assignee && !completed && (visible.status !== 'closed');
	const canResolve = mine && visible?.allowedStatuses.includes('done');
	const transitions = visible?.allowedStatuses || [];
	const filtered = query.trim() || status || unassigned || (view !== 'all');
	const statuses = deskStatuses.filter(value => {
		const finished = (value === 'closed') || (value === 'done');
		if (view === 'done') return finished;
		return !unassigned || !finished;
	});
	const startTicket = () => {
		setGuide(false);
		setDetailError('');
		setNewPriority(drafts.ticket.priority);
		setCreating(true);
		readerRef.current?.scrollTo(0, 0);
	};
	const cn = [ 'marginDesk', id || creating || guide ? 'withDetail' : '' ];
	const views: { id: string; icon: string; label: string; active: boolean; select: () => void }[] = [
		{ id: 'all', icon: 'type/file-tray-full', label: staff ? 'marginDeskAll' : 'marginDeskMyTickets',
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
	const canTake = staff && visible?.assignee && !mine && !completed && (visible.status !== 'closed');
	const hasDraft = !!draft.body.trim();
	const changeStatus = (status: string) => {
		if ((status === 'done' || status === 'waiting_response') && replies.reply?.body.trim()) {
			setDetailError(translate('marginDeskSendFirst'));
			return;
		};
		update({ status, ...((status === 'in_progress') && !visible.assignee ? { assignee: user.id } : {}) });
	};
	const vaultToggle = (
		<button className="deskIconButton deskVaultToggle" type="button" title={translate('marginDeskChannels')} aria-label={translate('marginDeskChannels')}
			onClick={() => sidebar.toggle(I.SidebarPanel.Left)}><Icon name="widget/vaultToggle" /></button>
	);

	return (
		<div className={cn.join(' ')}>
			<section className="deskQueue" aria-label={translate('marginDeskQueue')}>
				<div className="deskQueueBar">
					{vaultToggle}
					<button className="deskQuietButton" type="button" onClick={() => { go(); setGuide(true); }}>{translate('marginDeskGuide')}</button>
					<button className="deskIconButton deskSettings" type="button" title={settingsLabel} aria-label={settingsLabel}
						onClick={() => Action.openSettings('serviceDesk', '')}><Icon name="header/settings" /></button>
				</div>
				<div className="deskQueueBody">
					<div className="deskQueueHead">
						<h2>{translate('marginDeskTitle')}</h2>
						<button className="button dark size28" type="button" onClick={startTicket} disabled={creating || pending}>
							<Icon name="plus/menu" size={16} />{translate('marginDeskNew')}
						</button>
					</div>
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
						<DeskSelect className="deskStatusFilter" label={translate('marginDeskStatus')} value={status} onChange={setStatus}
							options={[ { id: '', name: translate('marginDeskAnyStatus') }, ...statuses.map(value => ({ id: value, name: statusName(value) })) ]} />
					</div> : null}
					<div className="deskList">
						{listError ? <div className="deskEmpty" role="alert">{listError}<button type="button" className="button blank size28" onClick={() => void loadList()}>{translate('marginDeskRefresh')}</button></div> : null}
						{listLoading ? <Loader /> : null}
						{!listLoading && !listError && !(isInbox ? notices.length : rows.length) ?
							<div className="deskEmpty">
								{translate(isInbox ? 'marginDeskNoNotifications' : filtered ? 'marginDeskNoMatches' : 'marginDeskNoTickets')}
								{!isInbox && filtered ? <button className="button blank size28" type="button" onClick={() => {
									selectView('all');
									setQuery('');
								}}>{translate('marginDeskReset')}</button> : null}
							</div> : null}
						{isInbox ? notices.map(notice => (
							<button type="button" className={'deskRow' + (notice.read ? '' : ' isUnread')} key={notice.id} onClick={() => readNotice(notice)}>
								<strong>{noticeText(notice)}</strong>
								<time title={displayDate(notice.createdAt)}>{shortDate(notice.createdAt)}</time>
								<span className="deskRowMeta">{code(notice.ticketId)}</span>
							</button>
						)) : rows.map(row => (
							<button type="button" className="deskRow" key={row.id} aria-current={!creating && (row.id === id)} onClick={() => go(row.id)}>
								<strong title={row.title}>{row.title}</strong>
								<time title={displayDate(row.updatedAt)}>{shortDate(row.updatedAt)}</time>
								<span className="deskRowMeta">
									<Status status={row.status} />
									<span className="deskOwner">{code(row.id)}</span>
								</span>
							</button>
						))}
						{cursor ? <button className="button blank size28 deskMore" type="button" disabled={listLoading}
							onClick={() => { setListLoading(true); void loadList(undefined, cursor); }}>{translate('marginDeskMore')}</button> : null}
					</div>
				</div>
			</section>
			<section className="deskReader" aria-label={translate('marginDeskTicket')}>
				<div className="deskReaderBar">
					<div className="deskReaderNav">
						{vaultToggle}
						<button className="deskIconButton deskBack" type="button" title={translate('marginDeskBack')} aria-label={translate('marginDeskBack')} onClick={() => go()}>
							<Icon name="arrow/chevron" />
						</button>
					</div>
					{creating || id ? <div className="deskReaderPath">
						<Icon name="type/ticket" size={16} />
						<span>{creating ? translate('marginDeskNew') : code(id) + (visible ? ' · ' + visible.title : '')}</span>
					</div> : null}
					{visible && !creating ? <div className="deskReaderActions">
						{canTake ? <button className="button blank size28" type="button" disabled={pending}
							onClick={() => update({ assignee: user.id, ...(canStart ? { status: 'in_progress' } : {}) })}>
							{translate('marginDeskAssignSelf')}
						</button> : null}
						{canClaim || (mine && canStart && (visible.status !== 'closed')) ?
							<button type="button" className="button black size28" disabled={pending}
								onClick={() => update({ assignee: user.id, ...(canStart ? { status: 'in_progress' } : {}) })}>
								{translate(visible.assignee ? 'marginDeskStart' : 'marginDeskAssignSelf')}
							</button> : null}
						{completed && (staff || (visible.author.id === user.id)) ? <>
							<button type="button" className="button blank size28" disabled={pending} onClick={() => update({ status: 'waiting_support' })}>
								{translate('marginDeskReopen')}
							</button>
							<button type="button" className="button black size28" disabled={pending} onClick={() => update({ status: 'closed' })}>
								{translate('marginDeskConfirm')}
							</button>
						</> : null}
					</div> : null}
				</div>
				<div className="deskReaderScroll" ref={readerRef}>
					{!creating && detailLoading ? <Loader /> : null}
					{!id && !creating ? <div className="deskPage deskGuide">
						<div className="deskBrand" />
						<h1 className="deskTitle">{translate('marginDeskTitle')}</h1>
						<p>{translate('marginDeskGuideIntro')}</p>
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
						if (!title.trim() || !description.trim()) {
							setDetailError(translate('marginDeskInvalid'));
							return;
						};
						void mutate(async () => {
							const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets', method: 'POST',
								body: { title, description, ...messageContent(parts), priority } });
							drafts.ticket = emptyTicket();
							selectView('all');
							setQuery('');
							go(data.id);
							setListRevision(count => count + 1);
						});
					}}>
						<textarea className="deskTitle" rows={1} name="title" defaultValue={drafts.ticket.title} aria-label={translate('marginDeskSubject')}
							onKeyDown={event => {
								if ((event.key === 'Enter') && !event.nativeEvent.isComposing) {
									event.preventDefault();
									editor.current?.focus();
								};
							}}
							onChange={event => drafts.ticket.title = event.target.value} placeholder={translate('marginDeskSubjectHint')} autoFocus maxLength={160} required />
						<div className="deskProperties">
							<span className="deskProperty">{translate('marginDeskPriority')}
								<DeskSelect label={translate('marginDeskPriority')} value={newPriority} disabled={pending} options={priorityOptions()}
									onChange={value => { drafts.ticket.priority = value; setNewPriority(value); }}>
									<span className={'deskPriority ' + newPriority}>{priorityName(newPriority)}</span>
								</DeskSelect>
							</span>
						</div>
						<DeskBlocks ref={editor} parts={drafts.ticket.parts} placeholder={translate('marginDeskDescriptionHint')} disabled={pending}
							onChange={(parts, description) => Object.assign(drafts.ticket, { parts, description })} />
						<div className="deskActions">
							{attachButton}
							<button className="button black size28" type="submit" disabled={pending}>{translate('marginDeskSubmit')}</button>
							<button type="button" className="button blank size28" disabled={pending} onClick={() => {
								drafts.ticket = emptyTicket();
								setDetailError('');
								setCreating(false);
							}}>{translate('commonCancel')}</button>
						</div>
					</form> : null}
					{visible && !creating ? <article className="deskPage deskArticle" key={visible.id}>
						<h1 className="deskTitle">{visible.title}</h1>
						<div className="deskStateRow">
							<div className={'deskState ' + visible.status}>
								{transitions.length ? <DeskSelect label={translate('marginDeskStatus')} value={visible.status} disabled={pending} onChange={changeStatus}
									options={[ visible.status, ...transitions ].map(value => ({ id: value, name: statusName(value) }))}>
									{statusName(visible.status)}
								</DeskSelect> : statusName(visible.status)}
							</div>
							<button type="button" className="deskQuietButton" aria-expanded={properties} onClick={() => setProperties(!properties)}>
								<Icon name="arrow/chevron" size={12} />{translate('marginDeskProperties')}
							</button>
						</div>
						{properties ? <div className="deskDetails" role="group" aria-label={translate('marginDeskProperties')}>
							<span>{translate('marginDeskAssignee')}</span>
							{staff ? <DeskSelect label={translate('marginDeskAssignee')} value={visible.assignee || ''} disabled={pending} onChange={value => update({ assignee: value })}
								options={[ { id: '', name: translate('marginDeskUnassigned') }, ...team ]}>{authorName(visible.assignee)}</DeskSelect> :
								<strong>{authorName(visible.assignee)}</strong>}
							<span>{translate('marginDeskPriority')}</span>
							{staff ? <DeskSelect label={translate('marginDeskPriority')} value={visible.priority} disabled={pending} onChange={value => update({ priority: value })}
								options={priorityOptions()}><span className={'deskPriority ' + visible.priority}>{priorityName(visible.priority)}</span></DeskSelect> :
								<strong className={'deskPriority ' + visible.priority}>{priorityName(visible.priority)}</strong>}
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
									{event.priority ? ' · ' + priorityName(event.priority) : ''}
									{'assignee' in event && event.assignee !== null ? ' · ' + authorName(event.assignee) : ''}
								</div>) : translate('marginDeskNoChanges')}
							</div> : null}
							{visible.replies.map((reply, index) => (
								<div className={'deskReply' + (reply.internal ? ' isInternal' : '')} key={index}>
									<div className="deskReplyMeta"><Avatar name={reply.author.name} /><strong>{reply.author.name}</strong><time>{displayDate(reply.createdAt)}</time>
										{reply.internal ? <span className="deskInternalLabel"><Icon name="common/lock" size={14} />{translate('marginDeskInternal')}</span> : null}</div>
									<div className="deskReplyContent">
										{reply.parts?.length ? <DeskBlocks parts={reply.parts} documents={reply.documents} /> : <>
										{reply.body ? <DeskText text={reply.body} /> : null}
										{reply.documents.map((document, idx) => <DeskDocumentLink key={document.spaceId + '/' + document.id + '/' + idx} document={document} />)}
										</>}
									</div>
								</div>
							))}
						</section>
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
						const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
						const transition = action ? { status: action, revision: visible.revision } : {};
						if (pending || !hasDraft || (internal && !staff)) return;
						void mutate(async () => {
							const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets/' + target + '/replies', method: 'POST',
								body: { ...transition, body: draft.body, ...messageContent(draft.parts), internal } });
							const remaining = { ...drafts.replies.get(target) };
							delete remaining[mode];
							if (remaining.note || remaining.reply) drafts.replies.set(target, remaining);
							else drafts.replies.delete(target);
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
						<fieldset className={'deskComposerInner' + (internal ? ' isInternal' : '')} disabled={pending}>
							{staff ? <div className="deskReplyModes" role="group" aria-label={translate('marginDeskReplyMode')}>
								<button type="button" aria-pressed={!internal} onClick={() => setMode('reply')}>
									{translate('marginDeskPublicReply')}
								</button>
								<button type="button" aria-pressed={internal} onClick={() => setMode('note')}>
									<Icon name="common/lock" size={14} />{translate('marginDeskNote')}
								</button>
							</div> : null}
							<DeskBlocks ref={editor} key={visible.id + '-' + mode + '-' + sent} parts={draft.parts} disabled={pending}
								placeholder={translate(internal ? 'marginDeskPrivateHint' : 'marginDeskReply')}
								onChange={(parts, body) => changeDraft({ parts, body })}
								onSubmit={() => composer.current?.requestSubmit()} />
							<div className="deskComposerRow">
								{attachButton}
								{internal ? <span className="deskNoteVisibility">{translate('marginDeskInternal')}</span> : null}
								<div className="deskComposerActions">
									{canResolve && !internal ? hasDraft ? <>
										<button className="button blank size28" type="submit" value="waiting_response" disabled={!draft.body.trim()}>
											{translate('marginDeskAsk')}
										</button>
										<button className="button blank size28" type="submit" value="done" disabled={!draft.body.trim()}>{translate('marginDeskSendResolve')}</button>
									</> : <button className="button blank size28" type="button" onClick={() => update({ status: 'done' })}>{translate('marginDeskResolve')}</button> : null}
									{internal ? <button className="button black size28" type="submit" disabled={!hasDraft}>{translate('marginDeskAddNote')}</button> :
										<button className="deskSend" type="submit" disabled={!hasDraft} title={translate('marginDeskSend')} aria-label={translate('marginDeskSend')}>
											<Icon name="comment/send" />
										</button>}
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
