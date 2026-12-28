import React, { useEffect, useState } from 'react';

type Invitations = {
	mode: 'closed' | 'invite' | 'open';
	serviceDesk: boolean;
	active: number;
	capacity: number;
	link: string | null;
};

type Change = { action: 'enable' | 'close' | 'rotate' } | { action: 'desk'; enabled: boolean };

const TeamInvitations = () => {
	const [ data, setData ] = useState<Invitations>();
	const [ failed, setFailed ] = useState(false);
	const [ pending, setPending ] = useState(false);

	useEffect(() => {
		const controller = new AbortController();
		fetch('/team/invitations', { cache: 'no-store', signal: controller.signal }).then(async response => {
			if (response.status === 403) return;
			if (!response.ok) throw new Error('invitations');
			setData(await response.json());
		}).catch(() => {
			if (!controller.signal.aborted) setFailed(true);
		});
		return () => controller.abort();
	}, []);

	const change = async (value: Change) => {
		if (pending) return;
		setPending(true);
		setFailed(false);
		try {
			const response = await fetch('/team/invitations', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
			});
			if (!response.ok && response.status !== 409) throw new Error('invitations');
			setData(await response.json());
		} catch {
			setFailed(true);
		} finally {
			setPending(false);
		};
	};

	if (!data) return failed ? <a href="/team/account" className="button blank size36">{translate('marginManageAccount')}</a> : null;

	const full = data.active >= data.capacity;
	const active = data.mode !== 'closed';
	const confirm = (action: 'rotate' | 'close', title: string) => S.Popup.open('confirm', { data: {
		title, text: translate('marginTeamInviteInvalidated'), textConfirm: title, textCancel: translate('commonCancel'),
		onConfirm: () => change({ action }),
	} });

	return <section className="marginDeskSettings teamSpaces">
		<h2>{translate('marginTeamStaff')}</h2>
		<p>{U.String.sprintf(translate('marginTeamSeatsUsed'), data.active, data.capacity)}</p>
		{full ? <p role="status">{translate('marginTeamInviteFull')}</p> :
			<p>{translate(active ? 'marginTeamInviteShareHint' : 'marginTeamInviteClosedHint')}</p>}
		{(data.mode === 'open') && <p>{translate('marginTeamInviteOpen')}</p>}
		<div className="deskDirection">
			{active ? <button className="button black size28" type="button" disabled={full || pending}
				onClick={() => U.Common.copyToast(translate('marginTeamInviteLink'), data.link)}>{translate('marginTeamInviteCopy')}</button> :
				<button className="button black size28" type="button" disabled={full || pending}
					onClick={() => void change({ action: 'enable' })}>{translate('marginTeamInviteEnable')}</button>}
			{(data.mode === 'invite') && <button className="button blank size28" type="button" disabled={pending}
				onClick={() => confirm('rotate', translate('marginTeamInviteRotate'))}>{translate('marginTeamInviteRotate')}</button>}
			{active && <button className="button blank size28" type="button" disabled={pending}
				onClick={() => confirm('close', translate('marginTeamInviteClose'))}>{translate('marginTeamInviteClose')}</button>}
		</div>
		<div className="deskDirection">
			<label><input type="checkbox" checked={data.serviceDesk} disabled={pending}
				onChange={event => void change({ action: 'desk', enabled: event.currentTarget.checked })} /> {translate('marginTeamInviteDesk')}</label>
			<a className="button blank size28" href="/team/account">{translate('marginTeamManageAccounts')}</a>
		</div>
		{failed && <p className="deskError" role="alert">{translate('marginTeamError')}</p>}
	</section>;
};

export default TeamInvitations;
