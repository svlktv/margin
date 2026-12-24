import React, { useEffect, useState } from 'react';
import { Title } from 'Component';
import DeskConnection from '../../../serviceDesk/connection';
import { callDesk, disconnectDesk, useDeskSession } from 'Lib/serviceDesk';
import { deskRoles, type DeskAccess, type DeskRole, type DeskUser } from 'Lib/serviceDeskProtocol';

const DeskUsers = ({ accountId, currentUser }: { accountId: string; currentUser: DeskUser }) => {
	const [ users, setUsers ] = useState<DeskUser[]>([]);
	const [ search, setSearch ] = useState('');
	const filtered = users.filter(user => user.name.toLowerCase().includes(search.trim().toLowerCase()))
		.sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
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
			<h2>{translate('marginDeskUsers')}</h2>
			<p>{translate('marginDeskRolesHelp')}</p>
			<form className="deskUserForm" onSubmit={event => {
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
			</form>
			{error ? <div role="alert" className="deskError">{error}</div> : null}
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
				{filtered.map(user => (
					<div key={user.id} className="deskUser">
						<strong>{user.name}{user.id === currentUser.id ? ' · ' + translate('marginDeskYou') : ''}</strong>
						<select aria-label={user.name + ' · ' + translate('marginDeskRole')} value={user.role} disabled={pending || user.id === currentUser.id}
							onChange={event => void change(user, { role: event.target.value as DeskRole })}>
							{deskRoles.map(value => <option key={value} value={value}>{translate('marginDeskRole_' + value)}</option>)}
						</select>
						<label><input type="checkbox" checked={user.active} disabled={pending || user.id === currentUser.id}
							onChange={event => void change(user, { active: event.target.checked })} />{translate('marginDeskActive')}</label>
						<button type="button" className="button blank size28" disabled={pending || !!access || !user.active || user.id === currentUser.id}
							onClick={() => S.Popup.open('confirm', { data: {
								title: translate('marginDeskNewKey') + ' · ' + user.name, text: translate('marginDeskReplaceKeyHint'),
								textConfirm: translate('marginDeskNewKey'), textCancel: translate('commonCancel'),
								onConfirm: () => void run(async () => {
									const { data } = await callDesk<DeskAccess>(accountId, { path: '/users/' + user.id + '/access-key', method: 'POST' });
									setAccess(data);
								}),
							} })}>{translate('marginDeskNewKey')}</button>
					</div>
				))}
			</div>
		</div>
	);
};

const DeskSettings = () => {
	const accountId = S.Auth.account?.id || '';
	const session = useDeskSession(accountId);
	return (
		<div className="marginDeskSettings">
			<Title text={translate('marginDeskTitle')} />
			{!session ? <DeskConnection key={accountId} accountId={accountId} /> : <>
				<div className="deskSession">
					<span>{session.user.name} · {translate('marginDeskRole_' + session.user.role)}</span>
					<button type="button" className="button blank size28" onClick={() => void disconnectDesk(accountId)}>{translate('marginDeskDisconnect')}</button>
				</div>
				{session.user.role === 'admin' ? <DeskUsers key={accountId} accountId={accountId} currentUser={session.user} /> : null}
			</>}
		</div>
	);
};

export default DeskSettings;
