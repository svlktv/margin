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
const emptyDraft = (): Draft => ({ body: '', internal: false, documents: [] });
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
	const [ status, setStatus ] = useState('');
	const [ rows, setRows ] = useState<DeskSummary[]>([]);
	const [ notices, setNotices ] = useState<DeskNotice[]>([]);
	const [ cursor, setCursor ] = useState<number>(null);
	const [ ticket, setTicket ] = useState<DeskTicket>(null);
	const [ team, setTeam ] = useState<DeskPerson[]>([]);
	const [ creating, setCreating ] = useState(false);
	const [ fields, setFields ] = useState(() => staff && window.innerWidth >= 1380);
	const [ draft, setDraft ] = useState<Draft>(emptyDraft);
	const [ listError, setListError ] = useState('');
	const [ detailError, setDetailError ] = useState('');
	const [ pending, setPending ] = useState(false);
	const [ listLoading, setListLoading ] = useState(true);
	const [ detailLoading, setDetailLoading ] = useState(false);
	const [ refresh, setRefresh ] = useState(0);
	const [ showActivity, setShowActivity ] = useState(false);
	const drafts = useRef(new Map<number, Draft>());
	const readerRef = useRef<HTMLDivElement>(null);
	const scopeRef = useRef(0);
	const currentId = useRef(id);
	currentId.current = id;
	const listEndpoint = view === 'notifications' ? '/notifications' : '/tickets';
	const isInbox = view === 'notifications';

	function queryParams (before?: number) {
		const params = new URLSearchParams();
		if (!isInbox) {
			if (query.trim()) params.set('q', query.trim());
			if (status) params.set('status', status);
			if (view === 'mine' && staff) params.set('mine', 'true');
			if (view === 'done') params.set('done', 'true');
		};
		if (before) params.set('before', String(before));
		return listEndpoint + '?' + params.toString();
	}

	async function loadList (signal?: AbortSignal, before?: number) {
		const scope = scopeRef.current;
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
	}, [ view, query, status, staff ]);

	useEffect(() => {
		if (!refresh && !unread) return;
		const controller = new AbortController();
		void loadList(controller.signal);
		return () => controller.abort();
	}, [ refresh, unread ]);

	useEffect(() => {
		const controller = new AbortController();
		void callDesk<DeskPerson[]>(accountId, { path: '/staff' }, controller.signal)
			.then(reply => setTeam(reply.data || [])).catch(() => {});
		return () => controller.abort();
	}, [ view, refresh ]);

	useEffect(() => {
		setTicket(null);
		setDetailError('');
		setShowActivity(false);
		setDraft(drafts.current.get(id) || emptyDraft());
		setDetailLoading(Boolean(id));
		readerRef.current?.scrollTo(0, 0);
		if (!id) return;
		const controller = new AbortController();
		const read = async () => {
			try {
				const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets/' + id }, controller.signal);
				if (!controller.signal.aborted) {
					setTicket(data);
					setDetailError('');
				};
			} catch (error) {
				if (!controller.signal.aborted) {
					setTicket(null);
					setDetailError(error.message);
				};
			} finally {
				if (!controller.signal.aborted) setDetailLoading(false);
			};
		};
		void read();
		const timer = window.setInterval(read, 20000);
		return () => { controller.abort(); window.clearInterval(timer); };
	}, [ id, refresh ]);

	useEffect(() => {
		if (!staff && view === 'mine') setView('all');
	}, [ staff, view ]);

	const go = (target?: number, replace = false) => {
		setCreating(false);
		U.Router.go('/main/service-desk' + (target ? '/' + target : ''), { replace });
	};
	const changeDraft = (value: Draft) => {
		drafts.current.set(id, value);
		setDraft(value);
	};
	const mutate = async (action: () => Promise<void>) => {
		if (pending) return;
		setPending(true);
		setDetailError('');
		try {
			await action();
		} catch (error) {
			if (error.name !== 'AbortError') setDetailError(error.message);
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
			if (currentId.current === target) setTicket(data);
			void loadList();
		});
	};
	const readNotice = (notice: DeskNotice) => {
		go(notice.ticketId);
		if (notice.read) return;
		void callDesk(accountId, { path: '/notifications/' + notice.id, method: 'PATCH' })
			.then(() => setRefresh(count => count + 1)).catch(error => setListError(error.message));
	};
	const authorName = (value: string) => team.find(person => person.id === value)?.name || translate('marginDeskUnassigned');
	const apps = [ { value: 'all', label: staff ? 'marginDeskAll' : 'marginDeskMyTickets' },
		...(staff ? [ { value: 'mine', label: 'marginDeskAssignedToMe' } ] : []),
		{ value: 'done', label: 'marginDeskCompleted' } ];
	const visible = ticket?.id === id ? ticket : null;
	const canReply = visible && visible.status !== 'closed';

	return (
		<div className={[ 'marginDesk', fields && visible ? 'withFields' : '', id || creating ? 'withDetail' : '' ].join(' ')}>
			<header className="deskHeader">
				<button className="deskIconButton" type="button" aria-label={translate('marginDeskChannels')}
					onClick={() => sidebar.toggle(I.SidebarPanel.Left)}><Icon name="widget/sidebarToggle" /></button>
				<Icon name="type/briefcase" /><span>{translate('marginDeskTitle')}</span>
				<div className="deskHeaderRight">
					<button className="button simple size28" type="button" aria-pressed={isInbox} onClick={() => {
						setView(isInbox ? 'all' : 'notifications');
						if (!isInbox) go();
					}}>
						<Icon name="menu/help/bell" />{translate('marginDeskNotifications')}{unread ? <span className="deskBadge">{unread}</span> : null}
					</button>
					<button className="deskIconButton" type="button" title={translate('commonAppSettings')} aria-label={translate('commonAppSettings')}
						onClick={() => Action.openSettings('serviceDesk', '')}><Icon name="header/settings" /></button>
				</div>
			</header>
			<div className="deskColumns">
				<section className="deskQueue" aria-label={translate('marginDeskQueue')}>
					<div className="deskQueueControls">
						<div className="deskQueueHead">
							<h2>{translate(isInbox ? 'marginDeskNotifications' : staff ? 'marginDeskQueue' : 'marginDeskMyTickets')}</h2>
							{!isInbox ? <button className="button black size28" type="button" onClick={() => { setDetailError(''); setCreating(true); }}>
								<Icon name="control/dataview/plus" />{translate('marginDeskNew')}
							</button> : null}
						</div>
						{!isInbox ? <>
							<div className="deskSearch"><Icon name="common/search" /><input value={query} onChange={event => setQuery(event.target.value)} type="search"
								aria-label={translate('marginDeskSearch')} placeholder={translate('marginDeskSearch')} /></div>
							<div className="deskTabs">
								{apps.map(item => <button key={item.value} type="button" aria-pressed={view === item.value} onClick={() => setView(item.value as View)}>{translate(item.label)}</button>)}
							</div>
							<select aria-label={translate('marginDeskStatus')} value={status} onChange={event => setStatus(event.target.value)}>
								<option value="">{translate('marginDeskAnyStatus')}</option>
								{deskStatuses.map(value => <option value={value} key={value}>{statusName(value)}</option>)}
							</select>
						</> : null}
					</div>
					<div className="deskList">
						{listError ? <div className="deskEmpty" role="alert">{listError}<button type="button" className="button simple size28" onClick={() => void loadList()}>{translate('marginDeskRefresh')}</button></div> : null}
						{listLoading ? <Loader /> : null}
						{!listLoading && !listError && !(isInbox ? notices.length : rows.length) ?
							<div className="deskEmpty">{translate(isInbox ? 'marginDeskNoNotifications' : 'marginDeskNoTickets')}</div> : null}
						{isInbox ? notices.map(notice => (
							<button type="button" className={'deskRow' + (notice.read ? '' : ' isUnread')} key={notice.id} onClick={() => readNotice(notice)}>
								<span className="deskRowMeta">{code(notice.ticketId)}<time>{displayDate(notice.createdAt)}</time></span>
								<strong>{translate('marginDeskNotice_' + notice.kind)}</strong>
							</button>
						)) : rows.map(row => (
							<button type="button" className="deskRow" key={row.id} aria-current={row.id === id} onClick={() => go(row.id)}>
								<span className="deskRowMeta">{code(row.id)}<time>{displayDate(row.updatedAt)}</time></span>
								<strong>{row.title}</strong>
								<span className="deskRowMeta"><Status status={row.status} />{staff ? <span>{row.author.name}</span> : null}</span>
							</button>
						))}
						{cursor ? <button className="button simple size28 deskMore" type="button" disabled={listLoading}
							onClick={() => { setListLoading(true); void loadList(undefined, cursor); }}>{translate('marginDeskMore')}</button> : null}
					</div>
				</section>
				<section className="deskReader" aria-label={translate('marginDeskTicket')}>
					{visible || creating || id ? <div className="deskReaderBar">
						<button className="deskIconButton deskBack" type="button" title={translate('marginDeskBack')} aria-label={translate('marginDeskBack')} onClick={() => go()}>
							<Icon name="arrow/chevron" />
						</button>
						{creating ? translate('marginDeskNew') : id ? code(id) : null}
						{visible && !creating ? <>
							<Status status={visible.status} />
							<button className="button simple size28 deskFieldsToggle" type="button" aria-expanded={fields} onClick={() => setFields(value => !value)}>
								<Icon name="header/settings" />{translate('marginDeskProperties')}
							</button>
						</> : null}
					</div> : null}
					<div className="deskReaderScroll" ref={readerRef}>
						{!creating && detailLoading ? <Loader /> : null}
						{detailError ? <div className="deskEmpty deskError" role="alert">{detailError}</div> : null}
						{!id && !creating ? <div className="deskEmpty">{translate('marginDeskSelectTicket')}</div> : null}
						{creating ? <form className="marginDeskForm deskNewTicket" onSubmit={event => {
							event.preventDefault();
							const form = new FormData(event.currentTarget);
							void mutate(async () => {
								const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets', method: 'POST',
									body: { title: form.get('title'), description: form.get('description'), priority: form.get('priority') } });
								go(data.id);
								setRefresh(count => count + 1);
							});
						}}>
							<h1>{translate('marginDeskNew')}</h1>
							<label>{translate('marginDeskSubject')}<input name="title" autoFocus maxLength={160} required /></label>
							<label>{translate('marginDeskDescription')}<textarea name="description" rows={5} maxLength={6000} required /></label>
							<label>{translate('marginDeskPriority')}<select name="priority" defaultValue="normal">
								{deskPriorities.map(priority => <option value={priority} key={priority}>{priorityName(priority)}</option>)}
							</select></label>
							<div className="deskActions">
								<button type="button" className="button simple size32" onClick={() => setCreating(false)}>{translate('commonCancel')}</button>
								<button className="button black size32" type="submit" disabled={pending}>{translate('marginDeskSubmit')}</button>
							</div>
						</form> : null}
						{visible && !creating ? <article className="deskArticle">
							<h1>{visible.title}</h1>
							<div className="deskByline"><Avatar name={visible.author.name} />{visible.author.name}<time>{displayDate(visible.createdAt)}</time></div>
							<div className="deskDescription"><DeskText text={visible.description} /></div>
							<div className="deskThreadHead"><h3>{translate('marginDeskConversation')}</h3>
								<button className="button simple size28" type="button" aria-pressed={showActivity} onClick={() => setShowActivity(value => !value)}>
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
						if (!draft.body.trim() && !draft.documents.length) return;
						void mutate(async () => {
							const { data } = await callDesk<DeskTicket>(accountId, { path: '/tickets/' + target + '/replies', method: 'POST',
								body: { body: draft.body, documents: draft.documents, internal: staff && draft.internal } });
							drafts.current.delete(target);
							if (currentId.current === target) {
								setTicket(data);
								setDraft(emptyDraft());
								requestAnimationFrame(() => { if (readerRef.current) readerRef.current.scrollTop = readerRef.current.scrollHeight; });
							};
							void loadList();
						});
					}}>
						<div className="deskComposerInner">
							<textarea rows={2} maxLength={6000} placeholder={translate('marginDeskReply')}
								aria-label={translate('marginDeskReply')} value={draft.body} onChange={event => changeDraft({ ...draft, body: event.target.value })} />
							{draft.documents.map(document => <DeskDocumentLink key={document.spaceId + '/' + document.id} document={document}
								onRemove={() => changeDraft({ ...draft, documents: draft.documents.filter(value => value !== document) })} />)}
							<div className="deskComposerRow">
								<button className="deskIconButton" type="button" title={translate('marginDeskAttach')} aria-label={translate('marginDeskAttach')}
									disabled={draft.documents.length >= 10} onClick={event => {
										const source = id;
										chooseDeskDocument(event.currentTarget, document => {
											if (currentId.current !== source) return;
											const lastDraft = drafts.current.get(source) || emptyDraft();
											if (!lastDraft.documents.some(value => value.id === document.id && value.spaceId === document.spaceId)) {
												changeDraft({ ...lastDraft, documents: [ ...lastDraft.documents, document ] });
											};
										});
									}}><Icon name="type/attach" /></button>
								{staff ? <label><input type="checkbox" checked={draft.internal} onChange={event => changeDraft({ ...draft, internal: event.target.checked })} />
									{translate('marginDeskInternal')}</label> : null}
								<button className="button black size28" type="submit" disabled={pending || !draft.body.trim() && !draft.documents.length}>{translate('marginDeskSend')}</button>
							</div>
						</div>
					</form> : null}
				</section>
				{visible && !creating && fields ? <aside className="deskFields" aria-label={translate('marginDeskProperties')}>
					<div className="deskFieldsHead"><strong>{translate('marginDeskProperties')}</strong>
						<button className="deskIconButton" type="button" aria-label={translate('commonClose')} onClick={() => setFields(false)}><Icon name="common/close" /></button>
					</div>
					<dl>
						<dt>{translate('marginDeskStatus')}</dt>
						<dd>{visible.allowedStatuses.length ? <select aria-label={translate('marginDeskStatus')} value={visible.status} disabled={pending} onChange={event => update({ status: event.target.value })}>
							<option value={visible.status}>{statusName(visible.status)}</option>
							{visible.allowedStatuses.map(status => <option key={status} value={status}>{statusName(status)}</option>)}
						</select> : <Status status={visible.status} />}</dd>
						<dt>{translate('marginDeskAssignee')}</dt>
						<dd>{staff ? <select aria-label={translate('marginDeskAssignee')} value={visible.assignee || ''} disabled={pending}
							onChange={event => update({ assignee: event.target.value })}>
							<option value="">{translate('marginDeskUnassigned')}</option>
							{team.map(person => <option value={person.id} key={person.id}>{person.name}</option>)}
						</select> : authorName(visible.assignee)}</dd>
						<dt>{translate('marginDeskPriority')}</dt>
						<dd>{staff ? <select aria-label={translate('marginDeskPriority')} value={visible.priority} disabled={pending} onChange={event => update({ priority: event.target.value })}>
							{deskPriorities.map(priority => <option value={priority} key={priority}>{priorityName(priority)}</option>)}
						</select> : priorityName(visible.priority)}</dd>
						<dt>{translate('marginDeskAuthor')}</dt><dd>{visible.author.name}</dd>
						<dt>{translate('marginDeskCreatedAt')}</dt><dd>{displayDate(visible.createdAt)}</dd>
					</dl>
					{staff && visible.assignee !== user.id && visible.status !== 'closed' ?
						<button className="button simple size28" type="button" disabled={pending}
							onClick={() => update({ assignee: user.id, ...(visible.allowedStatuses.includes('in_progress') ? { status: 'in_progress' } : {}) })}>
							{translate('marginDeskAssignSelf')}
						</button> : null}
				</aside> : null}
			</div>
		</div>
	);
};

export default DeskWorkspace;
