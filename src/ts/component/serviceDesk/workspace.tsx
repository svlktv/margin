import React, { useEffect, useRef, useState } from 'react';
import { Icon, Loader } from 'Component';
import * as I from 'Interface';
import { callDesk } from 'Lib/serviceDesk';
import { deskPriorities, deskStatuses, type DeskDocument, type DeskNotice, type DeskPerson,
	type DeskSummary, type DeskTicket, type DeskUser } from 'Lib/serviceDeskProtocol';
import { chooseDeskDocument, DeskDocumentLink, DeskText } from './documents';

type View = 'all' | 'mine' | 'done' | 'notifications';
type Draft = { body: string; internal: boolean; documents: DeskDocument[] };
type Props = { accountId: string; user: DeskUser; unread: number; id?: number };
const emptyTicket = () => ({ title: '', description: '', priority: 'normal' });
const emptyDraft = (): Draft => ({ body: '', internal: false, documents: [] });
// The session keeps the same user object until disconnect or a role change.
const sessionDrafts = new WeakMap<DeskUser, { ticket: ReturnType<typeof emptyTicket>; replies: Map<number, Draft> }>();
const displayDate = (time: number) => new Date(time).toLocaleString(S.Common.interfaceLang, {
	month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
const statusName = (status: string) => translate('marginDeskStatus_' + status);
const priorityName = (priority: string) => translate('marginDeskPriority_' + priority);
const code = (id: number) => 'SD-' + id;
const Status = ({ status }: { status: DeskSummary['status'] }) => (
	<span className={'deskStatus ' + status}>{statusName(status)}</span>
);
const Avatar = ({ name }: { name: string }) => (
	<span className="deskAvatar" aria-hidden="true">{name.split(/\s+/).slice(0, 2).map(part => [...part][0]).join('')}</span>
);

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
		const saved = sessionDrafts.get(user) || { ticket: emptyTicket(), replies: new Map<number, Draft>() };
		sessionDrafts.set(user, saved);
		return saved;
	});
	const [ creating, setCreating ] = useState(false);
	const [ fields, setFields ] = useState(false);
	const [ draft, setDraft ] = useState<Draft>(emptyDraft);
	const [ listError, setListError ] = useState('');
	const [ readError, setReadError ] = useState('');
	const [ detailError, setDetailError ] = useState('');
	const [ pending, setPending ] = useState(false);
	const [ listLoading, setListLoading ] = useState(true);
	const [ detailLoading, setDetailLoading ] = useState(false);
	const [ listRevision, setListRevision ] = useState(0);
	const [ refresh, setRefresh ] = useState(0);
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
		setDraft(drafts.replies.get(id) || emptyDraft());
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
		setDetailError('');
		setFields(false);
		setCreating(false);
		U.Router.go('/main/service-desk' + (target ? '/' + target : ''), {});
	};
	const changeDraft = (value: Draft) => {
		drafts.replies.set(id, value);
		setDraft(value);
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
				readerRef.current?.scrollTo(0, 0);
			};
		} finally {
			setPending(false);
		};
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
	const tabs: { value: View; label: string }[] = [ { value: 'all', label: 'marginDeskAll' },
		...(staff ? [ { value: 'mine' as const, label: 'marginDeskAssignedToMe' } ] : []),
		{ value: 'done', label: 'marginDeskCompleted' } ];
	const visible = ticket?.id === id ? ticket : null;
	const canReply = visible && (visible.status !== 'closed');
	const canStart = visible?.allowedStatuses.includes('in_progress');
	const mine = visible?.assignee === user.id;
	const completed = visible?.status === 'done';
	const canClaim = staff && visible && !visible.assignee && !completed && (visible.status !== 'closed');
	const canResolve = mine && visible?.allowedStatuses.includes('done');
	const transitions = visible?.allowedStatuses.filter(value => ![ 'done', 'waiting_response' ].includes(value)) || [];
	const filtered = query.trim() || status || unassigned || (view !== 'all');
	const statuses = deskStatuses.filter(value => {
		const finished = (value === 'closed') || (value === 'done');
		if (view === 'done') return finished;
		return !unassigned || !finished;
	});
	const startTicket = () => {
		setDetailError('');
		setFields(false);
		setCreating(true);
		readerRef.current?.scrollTo(0, 0);
	};
	const cn = [ 'marginDesk', fields && visible && !creating ? 'withFields' : '', id || creating ? 'withDetail' : '' ];

	return (
		<div className={cn.join(' ')}>
			<header className="deskHeader">
				<button className="deskIconButton" type="button" aria-label={translate('marginDeskChannels')}
					onClick={() => sidebar.toggle(I.SidebarPanel.Left)}><Icon name="widget/sidebarToggle" /></button>
				<Icon name="type/ticket" /><span>{translate('marginDeskTitle')}</span>
				<div className="deskHeaderRight">
					<button className="deskIconButton deskBell" type="button" aria-pressed={isInbox}
						title={translate(isInbox ? 'marginDeskQueueBack' : 'marginDeskNotifications')}
						aria-label={translate(isInbox ? 'marginDeskQueueBack' : 'marginDeskNotifications')} onClick={() => {
						selectView(isInbox ? 'all' : 'notifications');
						go();
					}}>
						<Icon name="menu/help/bell" />{unread ? <span className="deskBadge">{unread > 99 ? '99+' : unread}</span> : null}
					</button>
					<button className="deskIconButton" type="button" title={translate(user.role === 'admin' ? 'marginDeskUsers' : 'commonAppSettings')} aria-label={translate(user.role === 'admin' ? 'marginDeskUsers' : 'commonAppSettings')}
						onClick={() => Action.openSettings('serviceDesk', '')}><Icon name="header/settings" /></button>
					<button className="button black size28" type="button" onClick={startTicket} disabled={creating || pending}>
						<Icon name="control/dataview/plus" />{translate('marginDeskNew')}
					</button>
				</div>
			</header>
			<div className="deskColumns">
				<section className="deskQueue" aria-label={translate('marginDeskQueue')}>
					<div className="deskQueueControls">
						<div className="deskQueueHead">
							<h2>{translate(isInbox ? 'marginDeskNotifications' : staff ? 'marginDeskQueue' : 'marginDeskMyTickets')}</h2>
							{isInbox ? <button type="button" className="button blank size28" onClick={() => selectView('all')}>
								{translate('marginDeskQueueBack')}
							</button> : null}
						</div>
						{!isInbox ? <>
							<div className="deskSearch"><Icon name="common/search" size={14} /><input value={query} onChange={event => setQuery(event.target.value)} type="search"
								aria-label={translate('marginDeskSearch')} placeholder={translate('marginDeskSearch')} /></div>
							<div className="deskTabs">
								{tabs.map(item => <button key={item.value} type="button" aria-pressed={view === item.value} onClick={() => selectView(item.value)}>{translate(item.label)}</button>)}
							</div>
							<select aria-label={translate('marginDeskStatus')} value={status} onChange={event => setStatus(event.target.value)}>
								<option value="">{translate('marginDeskAnyStatus')}</option>
								{statuses.map(value => <option value={value} key={value}>{statusName(value)}</option>)}
							</select>
							{staff && (view === 'all') ? <label className="deskUnassigned">
								<input type="checkbox" checked={unassigned} onChange={event => {
									setUnassigned(event.target.checked);
									if ((status === 'done') || (status === 'closed')) setStatus('');
								}} />
								{translate('marginDeskUnclaimed')}
							</label> : null}
						</> : null}
					</div>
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
								<span className="deskRowMeta">{code(notice.ticketId)}<time>{displayDate(notice.createdAt)}</time></span>
								<strong>{translate('marginDeskNotice_' + notice.kind)}</strong>
							</button>
						)) : rows.map(row => (
							<button type="button" className="deskRow" key={row.id} aria-current={!creating && (row.id === id)} onClick={() => go(row.id)}>
								<span className="deskRowMeta">{code(row.id)}
									{[ 'high', 'critical' ].includes(row.priority) ? <span className={'deskPriority ' + row.priority}>{priorityName(row.priority)}</span> : null}
									<time>{displayDate(row.updatedAt)}</time></span>
								<strong>{row.title}</strong>
								<span className="deskRowMeta"><Status status={row.status} /><span className="deskOwner">{staff ? row.author.name : authorName(row.assignee)}</span></span>
							</button>
						))}
						{cursor ? <button className="button blank size28 deskMore" type="button" disabled={listLoading}
							onClick={() => { setListLoading(true); void loadList(undefined, cursor); }}>{translate('marginDeskMore')}</button> : null}
					</div>
				</section>
				<section className="deskReader" aria-label={translate('marginDeskTicket')}>
					{visible || creating || id ? <div className="deskReaderBar">
						<button className="deskIconButton deskBack" type="button" title={translate('marginDeskBack')} aria-label={translate('marginDeskBack')} onClick={() => go()}>
							<Icon name="arrow/chevron" />
						</button>
						{creating ? translate('marginDeskTicket') : id ? code(id) : null}
						{visible && !creating ? <>
							<Status status={visible.status} />
							<button className="button blank size28 deskFieldsToggle" type="button" aria-expanded={fields} onClick={() => setFields(value => !value)}>
								<Icon name="header/settings" />{translate('marginDeskProperties')}
							</button>
						</> : null}
					</div> : null}
					<div className="deskReaderScroll" ref={readerRef}>
						{!creating && detailLoading ? <Loader /> : null}
						{detailError || readError ? <div className="deskEmpty deskError" role="alert">{detailError || readError}
							{!creating ? <button type="button" className="button blank size28" onClick={() => { setDetailError(''); setRefresh(count => count + 1); }}>{translate('marginDeskRefresh')}</button> : null}
						</div> : null}
						{!id && !creating ? <div className="deskWelcome">
							<Icon name="type/ticket" size={44} />
							<span>{translate('marginDeskSelectTicket')}</span>
							<button className="button black size32" type="button" onClick={startTicket}>{translate('marginDeskNew')}</button>
						</div> : null}
						{creating ? <form className="marginDeskForm deskNewTicket" onSubmit={event => {
							event.preventDefault();
							const form = new FormData(event.currentTarget);
							if (!String(form.get('title')).trim() || !String(form.get('description')).trim()) {
								setDetailError(translate('marginDeskInvalid'));
								return;
							};
							void mutate(async () => {
								const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets', method: 'POST',
									body: { title: form.get('title'), description: form.get('description'), priority: form.get('priority') } });
								drafts.ticket = emptyTicket();
								selectView('all');
								setQuery('');
								go(data.id);
								setListRevision(count => count + 1);
							});
						}}>
							<h1>{translate('marginDeskNew')}</h1>
							<label>{translate('marginDeskSubject')}<input name="title" defaultValue={drafts.ticket.title}
								onChange={event => drafts.ticket.title = event.target.value} placeholder={translate('marginDeskSubjectHint')} autoFocus maxLength={160} required /></label>
							<label>{translate('marginDeskDescription')}<textarea name="description" defaultValue={drafts.ticket.description}
								onChange={event => drafts.ticket.description = event.target.value} placeholder={translate('marginDeskDescriptionHint')} rows={6} maxLength={6000} required /></label>
							<label>{translate('marginDeskPriority')}<select name="priority" defaultValue={drafts.ticket.priority}
								onChange={event => drafts.ticket.priority = event.target.value}>
								{deskPriorities.map(priority => <option value={priority} key={priority}>{priorityName(priority)}</option>)}
							</select></label>
							<div className="deskActions">
								<button type="button" className="button blank size32" disabled={pending} onClick={() => {
									drafts.ticket = emptyTicket();
									setDetailError('');
									setCreating(false);
								}}>{translate('commonCancel')}</button>
								<button className="button black size32" type="submit" disabled={pending}>{translate('marginDeskSubmit')}</button>
							</div>
						</form> : null}
						{visible && !creating ? <article className="deskArticle">
							<h1>{visible.title}</h1>
							<div className="deskByline"><Avatar name={visible.author.name} />{visible.author.name}<time>{displayDate(visible.createdAt)}</time></div>
							<div className="deskSummary">
								<div className="deskFacts">
									<span>{translate('marginDeskAssignee')} <strong>{authorName(visible.assignee)}</strong></span>
									<span>{translate('marginDeskPriority')} <strong className={'deskPriority ' + visible.priority}>{priorityName(visible.priority)}</strong></span>
								</div>
								{canClaim || (mine && canStart && (visible.status !== 'closed')) ?
									<button type="button" className="button black size28" disabled={pending}
										onClick={() => update({ assignee: user.id, ...(canStart ? { status: 'in_progress' } : {}) })}>
										{translate(visible.assignee ? 'marginDeskStart' : 'marginDeskAssignSelf')}
									</button> : null}
								{completed ? <>
									<button type="button" className="button blank size28" disabled={pending} onClick={() => update({ status: 'waiting_support' })}>
										{translate('marginDeskReopen')}
									</button>
									<button type="button" className="button black size28" disabled={pending} onClick={() => update({ status: 'closed' })}>
										{translate('marginDeskConfirm')}
									</button>
								</> : null}
							</div>
							<div className="deskDescription"><DeskText text={visible.description} /></div>
							<div className="deskThreadHead"><h3>{translate('marginDeskConversation')}</h3>
								<button className="button blank size28" type="button" aria-pressed={showActivity} onClick={() => setShowActivity(value => !value)}>
									<Icon name="common/clock" />{translate('marginDeskActivity')}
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
									<Avatar name={reply.author.name} />
									<div>
										<div className="deskReplyMeta"><strong>{reply.author.name}</strong><time>{displayDate(reply.createdAt)}</time>
											{reply.internal ? <span>{translate('marginDeskInternal')}</span> : null}</div>
										{reply.body ? <DeskText text={reply.body} /> : null}
										{reply.documents.map((document, idx) => <DeskDocumentLink key={document.spaceId + '/' + document.id + '/' + idx} document={document} />)}
									</div>
								</div>
							))}
						</article> : null}
					</div>
					{canReply && !creating ? <form className="deskComposer" onSubmit={event => {
						event.preventDefault();
						const target = visible.id;
						const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
						const transition = action ? { status: action, revision: visible.revision } : {};
						if (!draft.body.trim() && !draft.documents.length) return;
						void mutate(async () => {
							const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets/' + target + '/replies', method: 'POST',
								body: { ...transition, body: draft.body, documents: draft.documents, internal: staff && draft.internal } });
							drafts.replies.delete(target);
							if (currentId.current === target) {
								detailVersion.current++;
								setTicket(data);
								setDraft(emptyDraft());
								requestAnimationFrame(() => { if (readerRef.current) readerRef.current.scrollTop = readerRef.current.scrollHeight; });
							};
							setListRevision(count => count + 1);
						});
					}}>
						<fieldset className={'deskComposerInner' + (draft.internal ? ' isInternal' : '')} disabled={pending}>
							<textarea rows={2} maxLength={6000} placeholder={translate(draft.internal ? 'marginDeskPrivateHint' : 'marginDeskReply')}
								onKeyDown={event => {
									if ((event.key === 'Enter') && (event.ctrlKey || event.metaKey)) {
										event.preventDefault();
										event.currentTarget.form.requestSubmit();
									}
								}}
								aria-label={translate('marginDeskReply')} value={draft.body} onChange={event => changeDraft({ ...draft, body: event.target.value })} />
							{draft.documents.map(document => <DeskDocumentLink key={document.spaceId + '/' + document.id} document={document}
								onRemove={() => changeDraft({ ...draft, documents: draft.documents.filter(value => value !== document) })} />)}
							<div className="deskComposerRow">
								<button className="deskIconButton" type="button" title={translate('marginDeskAttach')} aria-label={translate('marginDeskAttach')}
									disabled={draft.documents.length >= 10} onClick={event => {
										const source = id;
										chooseDeskDocument(event.currentTarget, document => {
											if (currentId.current !== source) return;
											const lastDraft = drafts.replies.get(source) || emptyDraft();
											if (!lastDraft.documents.some(value => value.id === document.id && value.spaceId === document.spaceId)) {
												changeDraft({ ...lastDraft, documents: [ ...lastDraft.documents, document ] });
											};
										});
									}}><Icon name="type/attach" /></button>
								{staff ? <label><input type="checkbox" checked={draft.internal} onChange={event => changeDraft({ ...draft, internal: event.target.checked })} />
									{translate('marginDeskInternal')}</label> : null}
								<button className="button black size28" type="submit" disabled={pending || !draft.body.trim() && !draft.documents.length}>{translate(draft.internal ? 'marginDeskAddNote' : 'marginDeskSend')}</button>
							</div>
							{canResolve && !draft.internal ? <div className="deskComposerRow">
								<button className="button blank size28" type="submit" value="waiting_response" disabled={!draft.body.trim()}>
									{translate('marginDeskAsk')}
								</button>
								{draft.body.trim() || draft.documents.length ?
									<button className="button black size28" type="submit" value="done" disabled={!draft.body.trim()}>{translate('marginDeskSendResolve')}</button> :
									<button className="button blank size28" type="button" onClick={() => update({ status: 'done' })}>{translate('marginDeskResolve')}</button>}
							</div> : null}
						</fieldset>
					</form> : null}
				</section>
				{visible && !creating && fields ? <aside className="deskFields" aria-label={translate('marginDeskProperties')}>
					<div className="deskFieldsHead"><strong>{translate('marginDeskProperties')}</strong>
						<button className="deskIconButton" type="button" aria-label={translate('commonClose')} onClick={() => setFields(false)}><Icon name="common/close" /></button>
					</div>
					<dl>
						<dt>{translate('marginDeskStatus')}</dt>
						<dd>{transitions.length ? <select aria-label={translate('marginDeskStatus')} value={visible.status} disabled={pending} onChange={event => update({ status: event.target.value })}>
							<option value={visible.status}>{statusName(visible.status)}</option>
							{transitions.map(status => <option key={status} value={status}>{statusName(status)}</option>)}
						</select> : <Status status={visible.status} />}</dd>
						<dt>{translate('marginDeskAssignee')}</dt>
						<dd>{staff ? <select aria-label={translate('marginDeskAssignee')} value={visible.assignee || ''} disabled={pending}
							onChange={event => update({ assignee: event.target.value })}>
							<option value="">{translate('marginDeskUnassigned')}</option>
							{visible.assignee && !team.some(person => person.id === visible.assignee) ?
								<option value={visible.assignee} disabled>{authorName(visible.assignee)}</option> : null}
							{team.map(person => <option value={person.id} key={person.id}>{person.name}</option>)}
						</select> : authorName(visible.assignee)}</dd>
						<dt>{translate('marginDeskPriority')}</dt>
						<dd>{staff ? <select aria-label={translate('marginDeskPriority')} value={visible.priority} disabled={pending} onChange={event => update({ priority: event.target.value })}>
							{deskPriorities.map(priority => <option value={priority} key={priority}>{priorityName(priority)}</option>)}
						</select> : priorityName(visible.priority)}</dd>
						<dt>{translate('marginDeskAuthor')}</dt><dd>{visible.author.name}</dd>
						<dt>{translate('marginDeskCreatedAt')}</dt><dd>{displayDate(visible.createdAt)}</dd>
					</dl>
					{staff && visible.assignee && (visible.assignee !== user.id) && !completed && (visible.status !== 'closed') ?
						<button className="button blank size28" type="button" disabled={pending}
							onClick={() => update({ assignee: user.id, ...(visible.allowedStatuses.includes('in_progress') ? { status: 'in_progress' } : {}) })}>
							{translate('marginDeskAssignSelf')}
						</button> : null}
				</aside> : null}
			</div>
		</div>
	);
};

export default DeskWorkspace;
