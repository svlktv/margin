import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { Title, Label, Button, Error, IconObject } from 'Component';
import * as I from 'Interface';

const PopupInviteRequest = forwardRef<{}, I.Popup>((props, ref) => {

	const { param, close } = props;
	const { account } = S.Auth;
	const { data } = param;
	const { route, cid, key, objectId, messageId } = data;
	const [ error, setError ] = useState('');
	const [ joinedAccountId, setJoinedAccountId ] = useState('');
	const invite = data.invite || {};
	const refButton = useRef(null);
	const opened = useRef(false);
	const mounted = useRef(false);
	const spaceName = U.String.shorten(String(invite.spaceName || translate('defaultNamePage')), 32);
	const creatorName = U.String.shorten(String(invite.creatorName || translate('defaultNamePage')), 32);
	const manual = invite.inviteType === I.InviteType.WithApprove;
	const view = U.Space.getSpaceviewBySpaceId(invite.spaceId);
	const ready = view?.spaceAccountStatus === I.SpaceStatus.Active && U.Space.isReady(view);

	let title = '';
	let text = '';
	let button = '';

	switch (invite.inviteType) {
		case I.InviteType.WithApprove: {
			title = translate('popupInviteRequestAccessTitle');
			button = translate('popupInviteRequestRequestToJoin');
			text = translate('popupInviteRequestAccessTextData');
			break;
		};

		case I.InviteType.WithoutApprove:
			title = translate('popupInviteRequestInviteTitle');
			button = translate('commonJoin');
			text = translate('popupInviteRequestInviteTextData');
			break;
	};

	const onRequest = () => {
		if (!account || refButton.current?.isLoading()) {
			return;
		};

		refButton.current?.setLoading(true);

		C.SpaceJoin(account.info.networkId, invite.spaceId, cid, key, (message: any) => {
			refButton.current?.setLoading(false);

			if (message.error.code) {
				setError(message.error.description);
				return;
			};

			const rootId = keyboard.getRootId();
			U.Data.setTabTitle(rootId, rootId);

			setJoinedAccountId(account.id);
			if (manual) {
				analytics.event('ScreenRequestSent');
			} else {
				analytics.event('ClickJoinSpaceWithoutApproval');
			};
		});
	};

	useEffect(() => {
		mounted.current = true;
		analytics.event('ScreenInviteRequest', { route, type: invite.inviteType });
		return () => { mounted.current = false; };
	}, []);

	useEffect(() => {
		if (!joinedAccountId || joinedAccountId !== account?.id || !ready || opened.current) return;

		opened.current = true;
		U.Router.openInvitedSpace(invite.spaceId, objectId, messageId, () => mounted.current);
	}, [ ready, joinedAccountId, account?.id ]);

	return (
		<>
			<Label className="top" text={title} />
			
			<div className="iconWrapper">
				<IconObject 
					object={{ 
						layout: I.ObjectLayout.SpaceView, 
						name: spaceName, 
						iconImage: invite.iconImage,
						iconOption: invite.iconOption || 1,
						spaceType: invite.spaceType || I.SpaceType.Data,
					}}
					size={96} 
				/>
			</div>

			<Title text={spaceName} />
			<div className="label creator">
				{translate('popupInviteRequestCreatedBy')}
				<b>
					<IconObject 
						object={{ 
							layout: I.ObjectLayout.Participant, 
							iconImage: invite.creatorIcon, 
							name: creatorName,
						}}
					/>
					{creatorName}
				</b>
			</div>
			<div role="status">
				<Label className="text" text={joinedAccountId
					? translate(manual && !ready ? 'popupInviteInviteConfirmText' : 'marginInviteOpeningChannel')
					: text} />
			</div>

			<div className="buttons">
				{!joinedAccountId ? <Button ref={refButton} onClick={onRequest} text={button} color="accent" /> : null}
				<Button onClick={() => close()} text={translate(joinedAccountId ? 'commonClose' : 'commonCancel')} color="blank" />
			</div>

			<Error text={error} />
		</>
	);

});

export default PopupInviteRequest;
