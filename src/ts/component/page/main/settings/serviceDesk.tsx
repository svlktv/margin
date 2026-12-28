import { useTeamOwner } from 'Lib/web/hosted';
import React, { useEffect, useState } from 'react';
import { Title } from 'Component';
import { hostedWeb } from 'Lib/web/hosted';
import { deskSpaces } from '../../../serviceDesk/documents';
import DeskConnection from '../../../serviceDesk/connection';
import { alertsEnabled, setDeskAlerts, callDesk, disconnectDesk, useDeskPageAccess, useDeskSession } from 'Lib/serviceDesk';
import { deskRoles, type DeskQueue, type DeskAccess, type DeskRole, type DeskUser } from 'Lib/serviceDeskProtocol';

const Directions = ({ accountId, users }: { accountId: string; users: DeskUser[] }) => {
	const [ queues, setQueues ] = useState<DeskQueue[]>([]);
	const [ draft, setDraft ] = useState<DeskQueue>(null);
	const [ pending, setPending ] = useState(false);
	const [ error, setError ] = useState('');
	const staff = users.filter(user => user.active && (user.role !== 'employee'));

	useEffect(() => {
		const controller = new AbortController();
		callDesk<DeskQueue[]>(accountId, { path: '/queues' }, controller.signal)
			.then(reply => setQueues(reply.data))
			.catch(error => { if (!controller.signal.aborted) setError(error.message); });
		return () => controller.abort();
	}, [ accountId, users ]);

	const save = async (event: React.FormEvent) => {
		event.preventDefault();
		if (pending || !draft.name.trim()) return;
		setPending(true);
		setError('');
		try {
			const { data } = await callDesk<DeskQueue>(accountId, { path: '/queues', method: 'POST', body: draft });
			setQueues(list => draft.id ? list.map(item => item.id === data.id ? data : item) : [ ...list, data ]);
			setDraft(null);
		} catch (error) {
			setError(error.status === 409 ? translate('marginDeskQueueConflict') : error.message);
		} finally {
			setPending(false);
		};
	};
	return <>
		<h2>{translate('marginDeskDirections')}</h2>
		<p>{translate('marginDeskDirectionsHint')}</p>
		{queues.map(item => <div key={item.id} className="deskDirection">
			<div className="deskIdentity">
				<strong>{item.name}</strong>
				<small>{item.active ? staff.find(user => user.id === item.assignee)?.name || translate('marginDeskManual') : translate('marginDeskArchived')}</small>
			</div>
			<button type="button" className="button blank size28" disabled={!!draft} onClick={() => setDraft(item)}>{translate('commonEdit')}</button>
		</div>)}
		{draft ? <form className="deskUserForm deskDirectionForm" onSubmit={save}>
			<input autoFocus required maxLength={64} aria-label={translate('marginDeskDirection')} placeholder={translate('marginDeskDirectionName')}
				value={draft.name} disabled={pending} onChange={event => setDraft({ ...draft, name: event.target.value })} />
			<select aria-label={translate('marginDeskAssignee')} value={draft.assignee || ''} disabled={pending}
				onChange={event => setDraft({ ...draft, assignee: event.target.value || null })}>
				<option value="">{translate('marginDeskManual')}</option>
				{staff.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
			</select>
			{draft.id ? <label><input type="checkbox" checked={draft.active} disabled={pending}
				onChange={event => setDraft({ ...draft, active: event.target.checked })} /> {translate('marginDeskAccept')}</label> : null}
			<button type="submit" className="button black size28" disabled={pending || !draft.name.trim()}>{translate('commonSave')}</button>
			<button type="button" className="button blank size28" disabled={pending} onClick={() => { setDraft(null); setError(''); }}>{translate('commonCancel')}</button>
		</form> : <button type="button" className="button blank size28" onClick={() => setDraft({ id: undefined, active: true, name: '' })}>{translate('marginDeskAddDirection')}</button>}
		{error ? <div className="deskError" role="alert">{error}</div> : null}
	</>;
};

const DeskUsers = ({ accountId, currentUser }: { accountId: string; currentUser: DeskUser }) => {
	const teamOwner = useTeamOwner();
	const [ users, setUsers ] = useState<DeskUser[]>([]);
	const [ search, setSearch ] = useState('');
	const filtered = users.filter(user => [ user.name, user.login ].some(value => value?.toLowerCase().includes(search.trim().toLowerCase())))
		.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
	const [ library, setLibrary ] = useState(currentUser.librarySpaceId || '');
	const [ section, setSection ] = useState('marginDeskUsers');
	const spaces = deskSpaces().filter(space => space.isShared && !space.isOneToOne);
	const [ name, setName ] = useState('');
	const [ role, setRole ] = useState<DeskRole>('employee');
	const [ access, setAccess ] = useState<DeskAccess>(null);
	const [ error, setError ] = useState('');
	const [ pending, setPending ] = useState(false);

	useEffect(() => {
		const controller = new AbortController();
		callDesk<DeskUser[]>(accountId, { path: '/users' }, controller.signal)
			.then(reply => setUsers(reply.data || []))
			.catch(error => { if (!controller.signal.aborted) setError(error.message); });
		return () => controller.abort();
	}, [ accountId ]);

	const run = async (action: () => Promise<void>) => {
		if (pending) return;
		setPending(true);
		setError('');
		try {
			await action();
		} catch (error) {
			setError(error.message);
		} finally {
			setPending(false);
		};
	};
	const change = (user: DeskUser, values: Partial<Pick<DeskUser, 'role' | 'active'>>) => {
		const save = () => run(async () => {
			const { data } = await callDesk<DeskUser>(accountId, { path: '/users/' + user.id, method: 'PATCH', body: values });
			setUsers(list => list.map(item => item.id === data.id ? data : item));
		});
		const unassign = (user.role !== 'employee') && ((values.active === false) || (values.role === 'employee'));
		if (!unassign && (values.role !== 'admin')) return save();
		S.Popup.open('confirm', { data: {
			title: user.name,
			text: translate(unassign ? 'marginDeskUnassignHint' : 'marginDeskGrantAdmin'),
			textConfirm: translate('commonSave'), textCancel: translate('commonCancel'),
			onConfirm: save,
		} });
	};

	return (
		<div className="marginDeskUsers">
			{error ? <div role="alert" className="deskError">{error}</div> : null}
			<div className="deskSections">
				{[ 'marginDeskUsers', 'marginDeskDirections', 'marginDeskLibrary' ].map(key =>
					<button key={key} type="button" aria-pressed={section === key} onClick={() => setSection(key)}>{translate(key)}</button>
				)}
			</div>
			<div hidden={section !== 'marginDeskDirections'}>
				<Directions accountId={accountId} users={users} />
			</div>
			<div hidden={section !== 'marginDeskLibrary'}>
				<h2>{translate('marginDeskLibrary')}</h2>
				<p>{translate('marginDeskLibraryHint')}</p>
				<div className="deskUserForm">
					<select aria-label={translate('marginDeskLibrary')} value={library} disabled={pending}
						onChange={event => {
							const spaceId = event.target.value;
							void run(async () => {
								await callDesk(accountId, { path: '/library', method: 'PATCH', body: { spaceId: spaceId || null } });
								setLibrary(spaceId);
							});
						}}>
						<option value="">{translate('marginDeskSharedSpaces')}</option>
						{library && !spaces.some(space => space.targetSpaceId === library) ?
							<option disabled value={library}>{translate('marginDeskDocumentUnavailable')}</option> : null}
						{spaces.map(space => <option key={space.targetSpaceId} value={space.targetSpaceId}>{space.name}</option>)}
					</select>
				</div>
			</div>
			<div hidden={section !== 'marginDeskUsers'}>
				<h2>{translate('marginDeskUsers')}</h2>
				{teamOwner ? <button className="button blank size28" type="button"
					onClick={() => Action.openSettings('teamMembers', '')}>{translate('marginTeamStaff')}</button> : null}
				<details><summary>{translate('marginDeskRole')}</summary><p>{translate('marginDeskRolesHelp')}</p></details>
				{hostedWeb ? <p>{translate('marginDeskTeamHint')}</p> : <form className="deskUserForm" onSubmit={event => {
					event.preventDefault();
					void run(async () => {
						const { data } = await callDesk<DeskAccess>(accountId, { path: '/users', method: 'POST', body: { name, role } });
						setUsers(list => [ ...list, data.user ]);
						setAccess(data);
						setName('');
						setRole('employee');
					});
				}}>
					<input disabled={pending} required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder={translate('marginDeskName')} aria-label={translate('marginDeskName')} />
					<select disabled={pending} value={role} onChange={event => setRole(event.target.value as DeskRole)} aria-label={translate('marginDeskRole')}>
						{deskRoles.map(value => <option key={value} value={value}>{translate('marginDeskRole_' + value)}</option>)}
					</select>
					<button className="button black size32" type="submit" disabled={pending || !!access || !name.trim()}>{translate('marginDeskCreateUser')}</button>
				</form>}
				{access ? <div className="deskIssuedKey" role="status">
					<strong>{access.user.name}</strong>
					<p>{translate('marginDeskShareKey')}</p>
					<input readOnly value={access.key} aria-label={translate('marginDeskAccessKey')} onFocus={event => event.currentTarget.select()} />
					<button type="button" className="button blank size28" onClick={() => U.Common.copyToast(translate('marginDeskAccessKey'), access.key)}>{translate('commonCopy')}</button>
					<button type="button" className="button blank size28" onClick={() => setAccess(null)}>{translate('marginDeskKeySaved')}</button>
				</div> : null}
				<div className="deskUserForm">
					<input type="search" value={search} onChange={event => setSearch(event.target.value)}
						aria-label={translate('commonSearch')} placeholder={translate('commonSearch')} />
				</div>
				<div className="deskUserList">
					<div className="deskUserHead">
						<span>{translate('marginDeskName')}</span>
						<span>{translate('marginDeskRole')}</span>
						<span>{translate('marginDeskActive')}</span>
					</div>
					{filtered.map(user => (
						<div key={user.id} className="deskUser">
							<div className="deskIdentity">
								<strong>{user.name}{user.id === currentUser.id ? ' · ' + translate('marginDeskYou') : ''}</strong>
								{user.login && (user.login !== user.name) ? <small>{user.login}</small> : null}
							</div>
							<select aria-label={user.name + ' · ' + translate('marginDeskRole')} value={user.role} disabled={pending || user.id === currentUser.id}
								onChange={event => void change(user, { role: event.target.value as DeskRole })}>
								{deskRoles.map(value => <option key={value} value={value}>{translate('marginDeskRole_' + value)}</option>)}
							</select>
							<button className="deskToggle" type="button" role="switch" aria-checked={user.active} disabled={pending || (user.id === currentUser.id)}
								aria-label={user.name + ' · ' + translate('marginDeskActive')} title={translate('marginDeskActive')}
								onClick={() => change(user, { active: !user.active })} />
							{!hostedWeb ? <button type="button" className="button blank size28" disabled={pending || !!access || !user.active || user.id === currentUser.id}
								onClick={() => S.Popup.open('confirm', { data: {
									title: translate('marginDeskNewKey') + ' · ' + user.name, text: translate('marginDeskReplaceKeyHint'),
									textConfirm: translate('marginDeskNewKey'), textCancel: translate('commonCancel'),
									onConfirm: () => void run(async () => {
										const { data } = await callDesk<DeskAccess>(accountId, { path: '/users/' + user.id + '/access-key', method: 'POST' });
										setAccess(data);
									}),
								} })}>{translate('marginDeskNewKey')}</button> : null}
						</div>
					))}
				</div>
			</div>
		</div>
	);
};

const DeskSettings = () => {
	const accountId = S.Auth.account?.id || '';
	const allowed = useDeskPageAccess();
	const session = useDeskSession(allowed ? accountId : '');
	const [ alerts, setAlerts ] = useState(() => alertsEnabled(accountId));
	const [ blocked, setBlocked ] = useState(false);
	if (!allowed) return null;
	return (
		<div className="marginDeskSettings">
			<Title text={translate('marginDeskTitle')} />
			{!session ? <DeskConnection key={accountId} accountId={accountId} /> : <>
				<div className="deskSession">
					<span>{session.user.name} · {translate('marginDeskRole_' + session.user.role)}</span>
					{!hostedWeb ? <button type="button" className="button blank size28" onClick={() => void disconnectDesk(accountId)}>{translate('marginDeskDisconnect')}</button> : null}
				</div>
				<div className="deskAlertSetting">
					<div>
						<strong>{translate('marginDeskAlerts')}</strong>
						<p>{translate(blocked ? 'marginDeskAlertsBlocked' : 'marginDeskAlertsHint')}</p>
					</div>
					<button className="deskToggle" type="button" role="switch" aria-checked={alerts} aria-label={translate('marginDeskAlerts')}
						onClick={async () => {
							const saved = await setDeskAlerts(accountId, !alerts).catch(() => false);
							setBlocked(!saved);
							if (saved) setAlerts(!alerts);
						}} />
				</div>
				{session.user.role === 'admin' ? <DeskUsers key={accountId} accountId={accountId} currentUser={session.user} /> : null}
			</>}
		</div>
	);
};

export default DeskSettings;
