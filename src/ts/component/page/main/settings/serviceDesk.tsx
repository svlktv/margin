import React, { useEffect, useState } from 'react';
import { Title } from 'Component';
import DeskConnection from '../../../serviceDesk/connection';
import { callDesk, disconnectDesk, useDeskSession } from 'Lib/serviceDesk';
import { deskRoles, type DeskAccess, type DeskRole, type DeskUser } from 'Lib/serviceDeskProtocol';

const DeskUsers = ({ accountId, currentUser }: { accountId: string; currentUser: DeskUser }) => {
	const [ users, setUsers ] = useState<DeskUser[]>([]);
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
	const change = (user: DeskUser, values: Pick<DeskUser, 'role' | 'active'>) => run(async () => {
		const { data } = await callDesk<DeskUser>(accountId, { path: '/users/' + user.id, method: 'PATCH', body: values });
		setUsers(list => list.map(item => item.id === data.id ? data : item));
	});

	return (
		<div className="marginDeskUsers">
			<h2>{translate('marginDeskUsers')}</h2>
			<form className="deskUserForm" onSubmit={event => {
				event.preventDefault();
				void run(async () => {
					const { data } = await callDesk<DeskAccess>(accountId, { path: '/users', method: 'POST', body: { name, role } });
					setUsers(list => [ ...list, data.user ]);
					setAccess(data);
					setName('');
				});
			}}>
				<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder={translate('marginDeskName')} aria-label={translate('marginDeskName')} />
				<select value={role} onChange={event => setRole(event.target.value as DeskRole)} aria-label={translate('marginDeskRole')}>
					{deskRoles.map(value => <option key={value} value={value}>{translate('marginDeskRole_' + value)}</option>)}
				</select>
				<button className="button black size32" type="submit" disabled={pending}>{translate('marginDeskCreateUser')}</button>
			</form>
			{error ? <div role="alert" className="deskError">{error}</div> : null}
			{access ? <div className="deskIssuedKey" role="status">
				<strong>{access.user.name}</strong>
				<p>{translate('marginDeskShareKey')}</p>
				<input readOnly value={access.key} aria-label={translate('marginDeskAccessKey')} onFocus={event => event.currentTarget.select()} />
				<button type="button" className="button simple size28" onClick={() => U.Common.copyToast(translate('marginDeskAccessKey'), access.key)}>{translate('commonCopy')}</button>
				<button type="button" className="button simple size28" onClick={() => setAccess(null)}>{translate('commonClose')}</button>
			</div> : null}
			<div className="deskUserList">
				{users.map(user => (
					<div key={user.id} className="deskUser">
						<strong>{user.name}{user.id === currentUser.id ? ' · ' + translate('marginDeskYou') : ''}</strong>
						<select aria-label={user.name + ' · ' + translate('marginDeskRole')} value={user.role} disabled={pending || user.id === currentUser.id}
							onChange={event => void change(user, { role: event.target.value as DeskRole, active: user.active })}>
							{deskRoles.map(value => <option key={value} value={value}>{translate('marginDeskRole_' + value)}</option>)}
						</select>
						<label><input type="checkbox" checked={user.active} disabled={pending || user.id === currentUser.id}
							onChange={event => void change(user, { role: user.role, active: event.target.checked })} />{translate('marginDeskActive')}</label>
						<button type="button" className="button simple size28" disabled={pending || user.id === currentUser.id}
							onClick={() => S.Popup.open('confirm', { data: {
								title: translate('marginDeskNewKey'), text: translate('marginDeskReplaceKeyHint'),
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
					<button type="button" className="button simple size28" onClick={() => void disconnectDesk(accountId)}>{translate('marginDeskDisconnect')}</button>
				</div>
				{session.user.role === 'admin' ? <DeskUsers key={accountId} accountId={accountId} currentUser={session.user} /> : null}
			</>}
		</div>
	);
};

export default DeskSettings;
