import { isCommonSpace, registry, publishExisting, unpublish, teamPermission, createTeamSpace } from 'Lib/commonSpace';
import React, { forwardRef, useState, useRef, useEffect } from 'react';
import { Title, Label, Icon, Button, Switch, Filter, Error, UpsellBanner } from 'Component';
import Members from './share/members';
import * as I from 'Interface';

export const TeamSpaces = ({ space }: { space?: string }) => {
	const accountId = S.Auth.account.id;
	const [ data, setData ] = useState<Awaited<ReturnType<typeof registry>>>();
	const [ role, setRole ] = useState(I.ParticipantPermissions.Reader);
	const [ confirm, setConfirm ] = useState(false);
	const [ name, setName ] = useState('');
	const [ creating, setCreating ] = useState(false);
	const [ pending, setPending ] = useState(false);
	const [ failed, setFailed ] = useState(false);
	const [ permissions, setPermissions ] = useState<Record<string, I.ParticipantPermissions>>({});

	useEffect(() => {
		let active = true;
		registry(accountId).then(list => { if (active) setData(list); }).catch(() => setFailed(true));
		return () => { active = false; };
	}, [ accountId ]);

	useEffect(() => {
		let active = true;
		data?.managed?.filter(id => U.Space.isMyOwner(id) && (!space || (id === space))).forEach(id => {
			teamPermission(accountId, id).then(value => {
				if (active) setPermissions(previous => ({ ...previous, [id]: value }));
			}).catch(() => { if (active) setFailed(true); });
		});
		return () => { active = false; };
	}, [ data, space ]);

	const run = async (action: () => Promise<void>) => {
		if (pending) return;
		setPending(true);
		setFailed(false);
		try {
			await action();
		} catch {
			setFailed(true);
		} finally {
			setPending(false);
		};
	};

	if (!data?.space) return failed ? <div role="alert">{translate('marginTeamError')}</div> : null;
	const ids = [ data.space.spaceId, ...(data.additional || []).map(item => item.spaceId) ];
	const managed = (data.managed || []).filter(id => U.Space.isMyOwner(id));
	const shared = ids.includes(space);
	const canRemove = data.owner && shared && (space !== data.space.spaceId);
	const canChange = space && (shared ? (canRemove || managed.includes(space)) : (data.canPublish && U.Space.isMyOwner(space)));
	if (space && !shared && !canChange) return null;

	return <div className="marginDeskSettings teamSpaces">
		<h2>{translate(space ? 'marginTeamShare' : 'marginTeamSpaces')}</h2>
		{canChange ? <div className="deskDirection">
			<button type="button" className="button blank size28" aria-expanded={confirm} disabled={pending}
				onClick={() => setConfirm(!confirm)}>{translate(confirm ? 'commonCancel' : shared ? 'marginTeamStop' : 'marginTeamPublish')}</button>
		</div> : null}
		{confirm ? <>
			<p>{translate(shared ? (U.Space.isMyOwner(space) ? 'marginTeamStopHelp' : 'marginTeamDetach') : 'marginTeamPublishHelp')}</p>
			<div className="deskDirection">
				{!shared ? <select aria-label={translate('marginTeamDefaultRole')} value={role} disabled={pending}
					onChange={event => setRole(Number(event.target.value))}>
					<option value={I.ParticipantPermissions.Reader}>{translate('marginTeamReader')}</option>
					<option value={I.ParticipantPermissions.Writer}>{translate('marginTeamWriter')}</option>
				</select> : null}
				<button type="button" className="button black size28" disabled={pending} onClick={() => void run(async () => {
					setData(await (shared ? unpublish(accountId, space) : publishExisting(accountId, space, role)));
					setConfirm(false);
				})}>{translate(shared ? 'marginTeamStop' : 'marginTeamConfirm')}</button>
			</div>
		</> : null}
		{!space || shared ? <p>{translate('marginTeamDefaults')}</p> : null}
		{ids.filter(id => !space || (space === id)).map(id => {
			const title = U.Space.getSpaceviewBySpaceId(id)?.name || translate('marginCommonSpace');
			return <div key={id} className="deskDirection">
				<strong>{title}</strong>
				{((id === ids[0]) || !managed.includes(id)) ? <span>{translate(id === ids[0] ? 'marginTeamReader' : 'marginTeamShared')}</span> :
					<select aria-label={title} disabled={pending || (permissions[id] === undefined)} value={permissions[id] ?? ''}
						onChange={event => {
							const role = Number(event.target.value);
							void run(async () => {
								const updated = await teamPermission(accountId, id, role);
								setPermissions(previous => ({ ...previous, [id]: updated }));
							});
						}}>
						<option value="" disabled>…</option>
						<option value={I.ParticipantPermissions.Reader}>{translate('marginTeamReader')}</option>
						<option value={I.ParticipantPermissions.Writer}>{translate('marginTeamWriter')}</option>
					</select>}
			</div>;
		})}
		{!space && data.canPublish ? <form className="deskUserForm" onSubmit={event => {
			event.preventDefault();
			if (!name.trim()) return;
			void run(async () => {
				setCreating(true);
				try {
					setData(await createTeamSpace(accountId, name.trim()));
					setName('');
				} finally {
					setCreating(false);
				};
			});
		}}>
			<input required maxLength={64} value={name} disabled={pending} placeholder={translate('marginTeamName')}
				aria-label={translate('marginTeamName')} onChange={event => setName(event.target.value)} />
			<button type="submit" className="button black size28" disabled={!name.trim() || pending}>{translate(creating ? 'marginTeamCreating' : 'marginTeamCreate')}</button>
		</form> : null}
		{failed ? <div className="deskError" role="alert">{translate('marginTeamError')}</div> : null}
	</div>;
};

const PageMainSettingsSpaceShare = forwardRef<I.PageRef, I.PageSettingsComponent>((props, ref) => {

	const [ isLoading, setIsLoading ] = useState(false);
	const [ error, setError ] = useState('');
	const [ search, setSearch ] = useState('');
	const [ isSearching, setIsSearching ] = useState(false);
	const filterRef = useRef<any>(null);
	const switchRef = useRef<any>(null);
	const { space, isOnline } = S.Common;
	const spaceview = U.Space.getSpaceview();
	const invite = S.Common.inviteGet(space);
	const mySharedSpaces = U.Space.getMySharedSpacesList();
	const { sharedSpacesLimit } = U.Space.getProfile();
	const limitReached = sharedSpacesLimit && (mySharedSpaces.length >= sharedSpacesLimit);
	const isLocalNetwork = U.Data.isLocalNetwork();

	// Invite rights belong to the owner alone: admins add members and approve requests, but never
	// see or change the link.
	const common = isCommonSpace(space);
	const canManageInvite = !common && U.Space.canManageInvite() && (!limitReached || spaceview.isShared);
	const canToggleInvite = canManageInvite && isOnline && !isLocalNetwork;
	const canAddMembers = !common && U.Space.canMyParticipantModerate() && (!limitReached || spaceview.isShared);
	const hasLink = U.Space.hasVisibleInvite();
	const isUnsafe = U.Space.isInviteUnsafe();

	const init = () => {
		if (spaceview.isShared) {
			U.Space.getInvite(space);
		} else {
			S.Common.inviteClear(space);
		};
	};

	// Switch keeps its own state and only reads the prop on mount, so it has to be told when the
	// invite it stands for changes underneath it — on load, and when a request fails after the click.
	const syncSwitch = () => {
		switchRef.current?.setValue(!!S.Common.inviteGet(space)?.cid);
	};

	const setErrorHandler = (error: { description: string, code: number }) => {
		setIsLoading(false);

		if (!error.code) {
			return false;
		};

		setError(error.description);
		syncSwitch();
		return true;
	};

	const generate = () => {
		setIsLoading(true);
		setError('');

		// The default invite asks the owner to approve every join, and is kept in their account.
		C.SpaceInviteGenerate(space, I.InviteType.WithApprove, I.ParticipantPermissions.Reader, false, (message: any) => {
			if (setErrorHandler(message.error)) {
				return;
			};

			S.Common.inviteSet(space, {
				cid: message.inviteCid,
				key: message.inviteKey,
				inviteType: message.inviteType,
				permissions: message.permissions,
				heldByOwner: true,
			});

			Preview.toastShow({ text: translate('toastInviteGenerate') });
			analytics.event('ClickShareSpaceNewLink', { type: I.InviteLinkType.Manual });

			if (!spaceview.isShared) {
				analytics.event('ShareSpace');
			};
		});
	};

	const onLinkToggle = (e: any, v: boolean) => {
		if (!v) {
			// The confirm can be cancelled, and the switch has already flipped itself.
			Action.inviteRevoke(space, syncSwitch, syncSwitch);
			return;
		};

		if (spaceview.isShared) {
			generate();
			return;
		};

		setIsLoading(true);
		setError('');

		C.SpaceMakeShareable(space, (message: any) => {
			if (message.error.code == J.Error.Code.SpaceMakeShareable.LIMIT_REACHED) {
				setIsLoading(false);

				S.Popup.open('confirm', {
					data: {
						iconParam: { name: 'popup/header/warning', color: 'grey' },
						title: translate('popupConfirmSharedSpaceLimitTitle'),
						text: U.String.sprintf(translate('popupConfirmSharedSpaceLimitText'), sharedSpacesLimit),
						textConfirm: translate('popupConfirmSharedSpaceLimitButton'),
						canCancel: false,
						onConfirm: () => Action.membershipUpgrade(),
					},
				});
				analytics.event('ScreenHitShareSpaceLimit');
				return;
			};

			if (!setErrorHandler(message.error)) {
				generate();
			};
		});
	};

	const onCopy = () => {
		if (!hasLink) {
			return;
		};

		U.Common.copyToast('', U.Space.getInviteLink(invite.cid, invite.key), translate('toastInviteCopy'));
		analytics.event('ClickShareSpaceCopyLink', { route: analytics.route.settingsSpaceShare });
	};

	const onQr = () => {
		if (!hasLink) {
			return;
		};

		S.Popup.open('inviteQr', { data: { link: U.Space.getInviteLink(invite.cid, invite.key) } });
		analytics.event('ClickSettingsSpaceShare', { type: 'Qr' });
	};

	const onManage = () => {
		S.Popup.open('inviteManage', { data: { spaceId: space } });
	};

	const onAdd = () => {
		S.Popup.open('inviteAdd', { data: { spaceId: space } });
	};

	const onSearch = () => {
		if (isSearching) {
			setSearch('');
		};

		setIsSearching(!isSearching);
	};

	// What the caption tells the owner depends on who can join, with what, and who holds the link.
	const getLinkDescription = (): string => {
		if (!invite || !invite.cid) {
			return translate('popupSettingsSpaceShareLinkDescriptionOff');
		};

		const parts = [];

		if (invite.inviteType == I.InviteType.WithoutApprove) {
			parts.push(translate(invite.permissions == I.ParticipantPermissions.Writer ? 'popupSettingsSpaceShareLinkDescriptionEditor' : 'popupSettingsSpaceShareLinkDescriptionViewer'));
		} else {
			parts.push(translate('popupSettingsSpaceShareLinkDescriptionApprove'));
		};

		parts.push(translate(invite.heldByOwner ? 'popupSettingsSpaceShareLinkDescriptionOwner' : 'popupSettingsSpaceShareLinkDescriptionShared'));

		return parts.join(' ');
	};

	useEffect(() => {
		init();
	}, [ spaceview.spaceAccessType ]);

	// The invite arrives from the middleware after the first render.
	useEffect(() => {
		syncSwitch();
	}, [ invite?.cid ]);

	return (
		<>
			<div>
				<UpsellBanner components={[ 'members', 'space' ]} route={analytics.route.settingsSpaceShare} />
			</div>

			<div id="titleWrapper" className="titleWrapper">
				{isSearching ? (
					<Filter
						ref={filterRef}
						iconParam={{ name: 'common/search' }}
						placeholder={translate('popupSettingsSpaceShareSearchPlaceholder')}
						focusOnMount={true}
						size={36}
						onChange={v => setSearch(v)}
						onClear={onSearch}
					/>
				) : (
					<>
						<Title text={translate('commonMembers')} />

						<div className="side right">
							<Icon name="common/search" className="search" withBackground={true} onClick={onSearch} />
							{canAddMembers ? <Button className="c28" color="accent" text={translate('popupSettingsSpaceShareAddMembers')} onClick={onAdd} /> : ''}
						</div>
					</>
				)}
			</div>

			{common ? <TeamSpaces key={space} space={space} /> : null}
			{common ? <Label className="description" text={translate('marginCommonSpaceRoles')} /> : null}
			{canManageInvite ? (
				<div id="sectionInvite" className="section sectionInvite">
					<div className="inviteToggle">
						<div className="info">
							<Title text={translate('popupSettingsSpaceShareInviteLinkTitle')} />
							<Label text={getLinkDescription()} />
						</div>

						<Switch ref={switchRef} className="big" value={!!invite?.cid} readonly={isLoading || !canToggleInvite} onChange={onLinkToggle} />
					</div>

					{isUnsafe ? (
						<div className="inviteWarning">
							<Icon name="popup/header/warning" className="warning" />
							<Label text={translate('inviteUnsafeText')} />
							<Button className="c28" color="blank" text={translate('popupInviteManageReset')} onClick={() => Action.inviteReset(space)} />
						</div>
					) : ''}

					{hasLink ? (
						<div className="inviteButtons">
							<Button className="c36" color="blank" iconParam={{ name: 'menu/action/copy' }} text={translate('popupSettingsSpaceShareCopyLink')} onClick={onCopy} />
							<Button className="c36" color="blank" iconParam={{ name: 'common/qr' }} text={translate('popupSettingsSpaceShareQRCode')} onClick={onQr} />
							<Button className="c36" color="blank" iconParam={{ name: 'menu/action/settings' }} text={translate('popupSettingsSpaceShareManageLink')} onClick={onManage} />
						</div>
					) : ''}
				</div>
			) : ''}

			<Members {...props} search={isSearching ? search : ''} />
			<Error text={error} />
		</>
	);

});

export default PageMainSettingsSpaceShare;
