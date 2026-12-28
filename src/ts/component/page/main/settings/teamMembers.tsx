import React, { useEffect, useState } from 'react';
import { Icon, Loader, Title } from 'Component';
import * as I from 'Interface';

type Mode = 'closed' | 'invite' | 'open';
type Member = { login: string; enabled: boolean; hasProfile: boolean; serviceDesk: boolean };
type Team = { owner: string; mode: Mode; serviceDesk: boolean; link: string | null; members: Member[] };
type MemberAction = 'enable-desk' | 'disable-desk' | 'block' | 'allow' | 'recover';
type Change = { action: 'registration'; mode: Mode } | { action: 'rotate' } | { action: 'desk-default'; enabled: boolean } |
	{ action: MemberAction; login: string };
type Recovery = { login: string; code: string };

const PageSettingsTeamMembers = () => {
	const [ team, setTeam ] = useState<Team>();
	const [ search, setSearch ] = useState('');
	const [ recovery, setRecovery ] = useState<Recovery>();
	const [ pending, setPending ] = useState(false);
	const [ loading, setLoading ] = useState(true);
	const [ error, setError ] = useState('');
	const [ reload, setReload ] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		setError('');
		setLoading(true);
		fetch('/team/manage', { cache: 'no-store', signal: controller.signal }).then(async response => {
			if (response.status === 403) throw new Error('marginTeamOwnerOnly');
			if (!response.ok) throw new Error('marginTeamManageError');
			setTeam(await response.json());
		}).catch(failure => {
			if (!controller.signal.aborted) setError(translate(failure.message === 'marginTeamOwnerOnly' ? failure.message : 'marginTeamManageError'));
		}).finally(() => {
			if (!controller.signal.aborted) setLoading(false);
		});
		return () => controller.abort();
	}, [ reload ]);

	const change = async (value: Change) => {
		if (pending) return;
		setPending(true);
		setError('');
		try {
			const response = await fetch('/team/manage', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
			});
			if (!response.ok) throw new Error('team');
			const next = await response.json();
			if (value.action === 'recover') setRecovery(next);
			else {
				setTeam(next);
				if (value.action === 'block' && recovery?.login === value.login) setRecovery(undefined);
			};
		} catch {
			setError(translate('marginTeamManageError'));
		} finally {
			setPending(false);
		};
	};

	const confirm = (title: string, text: string, value: Change) => S.Popup.open('confirm', { data: {
		title, text, textConfirm: title, textCancel: translate('commonCancel'), onConfirm: () => change(value),
	} });

	const chooseMode = (mode: Mode) => {
		const next: Change = { action: 'registration', mode };
		if (mode === 'open') return confirm(translate('marginTeamInvitePublic'), translate('marginTeamInviteOpen'), next);
		if (team.link) return confirm(translate(mode === 'closed' ? 'marginTeamInviteClose' : 'commonSave'), translate('marginTeamInviteInvalidated'), next);
		void change(next);
	};

	const memberMenu = (element: HTMLButtonElement, member: Member) => {
		const desk = member.serviceDesk ? 'disable-desk' : 'enable-desk';
		const access = member.enabled ? 'block' : 'allow';
		const options = [
			{ id: desk, name: translate(member.serviceDesk ? 'marginTeamDisableDesk' : 'marginTeamEnableDesk') },
			...(member.enabled ? [ { id: 'recover', name: translate('marginTeamIssueRecovery') } ] : []),
			{ id: access, name: translate(member.enabled ? 'marginTeamBlock' : 'marginTeamAllow') },
		];
		S.Menu.open('select', {
			element, horizontal: I.MenuDirection.Right, offsetY: 4,
			data: { options, onSelect: (_, option) => {
				const value: Change = { action: option.id, login: member.login };
				if (value.action === 'block') return confirm(option.name, translate('marginTeamBlockHint'), value);
				void change(value);
			} },
		});
	};

	const members = team?.members.filter(member => member.login.toLowerCase().includes(search.trim().toLowerCase())) || [];
	return <>
		<Title text={translate('marginTeamStaff')} />
		<div className="marginDeskSettings teamMembersSettings">
			{loading && <Loader />}
			{error && <div role="alert" className="deskError">{error} <button type="button" className="button blank size28"
				onClick={() => setReload(count => count + 1)}>{translate('marginDeskRefresh')}</button></div>}
			{team && <>
				<h2>{translate('marginTeamInviteTitle')}</h2>
				<div className="deskUserForm">
					<select aria-label={translate('marginTeamInviteTitle')} value={team.mode} disabled={pending}
						onChange={event => chooseMode(event.currentTarget.value as Mode)}>
						<option value="closed">{translate('marginTeamInviteClosed')}</option>
						<option value="invite">{translate('marginTeamInviteOnly')}</option>
						<option value="open">{translate('marginTeamInvitePublic')}</option>
					</select>
					<button className="button black size28" type="button" disabled={pending}
						onClick={() => team.link ? U.Common.copyToast(translate('marginTeamInviteLink'), team.link) : chooseMode('invite')}>
						{translate(team.link ? 'marginTeamInviteCopy' : 'marginTeamInviteMember')}</button>
					{(team.mode === 'invite') && <button className="button blank size28" type="button" disabled={pending}
						onClick={() => confirm(translate('marginTeamInviteRotate'), translate('marginTeamInviteInvalidated'), { action: 'rotate' })}>
						{translate('marginTeamInviteRotate')}</button>}
				</div>
				<p>{translate(team.link ? 'marginTeamInviteShareHint' : 'marginTeamInviteClosedHint')}</p>
				<div className="deskAlertSetting">
					<span>{translate('marginTeamInviteDesk')}</span>
					<button className="deskToggle" type="button" role="switch" aria-label={translate('marginTeamInviteDesk')}
						aria-checked={team.serviceDesk} disabled={pending} onClick={() => void change({
							action: 'desk-default', enabled: !team.serviceDesk,
						})} />
				</div>
				<h2>{translate('marginTeamAccounts')}</h2>
				<div className="deskUserForm">
					<input type="search" placeholder={translate('commonSearch')} aria-label={translate('commonSearch')}
						value={search} onChange={event => setSearch(event.currentTarget.value)} />
					<button className="button blank size28" type="button" disabled={pending || loading}
						onClick={() => setReload(count => count + 1)}>{translate('marginDeskRefresh')}</button>
					<button className="button blank size28" type="button" onClick={() => Action.openSettings('serviceDesk', '')}>
						{translate('marginTeamDeskRoles')}</button>
				</div>
				{members.length ? <div className="deskUserList">
					<div className="deskUserHead"><span>{translate('marginTeamLogin')}</span><span>{translate('marginTeamAccess')}</span><span /></div>
					{members.map(member => <React.Fragment key={member.login}>
						<div className="deskUser">
							<div className="deskIdentity"><strong>{member.login}</strong>
								{member.login === team.owner ? <small>{translate('marginTeamOwner')}</small> : null}
							</div>
							<div className="deskIdentity teamMemberAccess">
								<span>{translate(!member.enabled ? 'marginTeamBlocked' : member.hasProfile ? 'marginTeamEnabled' : 'marginTeamFirstLogin')}</span>
								<small>{translate(member.serviceDesk ? 'marginTeamDeskEnabled' : 'marginTeamDeskDisabled')}</small>
							</div>
							{member.login !== team.owner ? <button className="button blank size28 teamMemberActions" type="button" disabled={pending}
								aria-label={`${translate('marginTeamMemberActions')} ${member.login}`} onClick={event => memberMenu(event.currentTarget, member)}>
								<Icon name="common/more" size={20} />
							</button> : <span className="teamMemberActions" />}
						</div>
						{(recovery?.login === member.login) && <div className="deskIssuedKey" role="status">
							<strong>{U.String.sprintf(translate('marginTeamRecoveryFor'), recovery.login)}</strong>
							<p>{translate('marginTeamRecoveryHint')}</p>
							<input readOnly value={recovery.code} aria-label={translate('marginTeamRecoveryCode')} onFocus={event => event.currentTarget.select()} />
							<button className="button blank size28" type="button" onClick={() => U.Common.copyToast(translate('marginTeamRecoveryCode'), recovery.code)}>
								{translate('commonCopy')}</button>
							<button className="button blank size28" type="button" onClick={() => setRecovery(undefined)}>{translate('commonClose')}</button>
						</div>}
					</React.Fragment>)}
				</div> : <p>{translate('marginDeskNoMatches')}</p>}
			</>}
		</div>
	</>;
};

export default PageSettingsTeamMembers;
