import React, { forwardRef, useEffect, useState } from 'react';
import { Button, Frame, Label, Loader, Title } from 'Component';
import * as I from 'Interface';
import { dispatcher } from 'Lib/api/dispatcher';
import { Rpc_Object_Show_Response_Error_Code as ShowError } from 'Proto/pb/protos/commands';

const DOCUMENT_SYNC_WAIT = 30_000;

const PageMainObject = forwardRef<I.PageRef, I.PageComponent>((props, ref) => {

	const { isPopup } = props;
	const { params } = keyboard.getMatch(isPopup);
	const { id, spaceId, cid, key, messageId } = params;
	const [ failed, setFailed ] = useState(false);
	const [ attempt, setAttempt ] = useState(0);

	useEffect(() => {
		const { space } = S.Common;
		const route = params.route || analytics.route.app;
		const invite = U.Router.getObjectInviteRoute(params);

		if (invite) {
			U.Router.go(invite, { replace: true });
			analytics.event('OpenObjectByLink', { route, type: 'Invite' });
			return;
		};

		if ((id == J.Constant.blankId) && spaceId && (spaceId != space)) {
			U.Router.switchSpace(spaceId, '', false, {}, false);
			return;
		};

		let cancelled = false;
		let retryTimer = 0;
		const targetSpace = spaceId || space;
		setFailed(false);

		const open = (object: any) => {
			if (cancelled || S.Common.space !== targetSpace) return;
			const additional = messageId ? [ { key: 'messageId', value: messageId } ] : [];
			U.Object.openRoute({ ...object, spaceId: targetSpace, _routeParam_: { additional } });
			analytics.event('OpenObjectByLink', { route, objectType: object.type, type: 'Object' });
		};

		if (!id || !targetSpace) {
			setFailed(true);
		} else if (targetSpace !== space) {
			const additional = messageId ? [ { key: 'messageId', value: messageId } ] : [];
			const destination = U.Router.build({ page: 'main', action: 'object', id, spaceId: targetSpace, additional });
			U.Router.switchSpace(targetSpace, destination, false, {
				onRouteError: () => { if (!cancelled) setFailed(true); },
			}, false);
		} else {
			const deadline = Date.now() + DOCUMENT_SYNC_WAIT;
			const loadDocument = (delay = 500) => {
				if (cancelled || S.Common.space !== targetSpace) return;
				const view = U.Space.getSpaceviewBySpaceId(targetSpace);
				if (view?.isAccountRemoving || view?.isAccountDeleted) {
					setFailed(true);
					return;
				};

				// A recently joined channel can have the document before its index catches up,
				// or the channel can finish loading ahead of the document itself.
				dispatcher.request('ObjectShow', { objectId: id, traceId: '', spaceId: targetSpace }, message => {
					if (cancelled || S.Common.space !== targetSpace) return;
					const details = message.objectView?.details.find(it => it.id === id)?.details;
					if (!message.error.code && details && !details.isDeleted) {
						open(S.Detail.mapper({ ...details, id }));
						return;
					};

					const transient = [ ShowError.UNKNOWN_ERROR, ShowError.NOT_FOUND ].includes(message.error.code);
					if (!message.error.transport && transient && view?.isShared && Date.now() + delay < deadline) {
						retryTimer = window.setTimeout(() => loadDocument(Math.min(delay * 2, 4000)), delay);
					} else {
						setFailed(true);
					};
				});
			};

			U.Object.getByIds([ id ], { spaceId: targetSpace, limit: 1 }, ([ object ]) => {
				if (cancelled || S.Common.space !== targetSpace) return;
				if (object) {
					open(object);
				} else {
					loadDocument();
				};
			});
		};

		return () => {
			cancelled = true;
			window.clearTimeout(retryTimer);
		};
	}, [ isPopup, id, spaceId, cid, key, messageId, attempt ]);

	return (
		<div className="wrapper">
			<Frame>
				{failed ? <Title text={translate('marginLinkedDocumentUnavailable')} /> : <Loader />}
				<div role="status">
					<Label text={translate(failed ? 'marginLinkedDocumentUnavailableText' : 'marginLinkedDocumentOpening')} />
				</div>
				<div className="buttons">
					{failed ? <Button text={translate('commonRetry')} onClick={() => setAttempt(attempt + 1)} /> : null}
					<Button color="blank" text={translate('commonBack')} onClick={() => U.Space.openDashboardOrVoid()} />
				</div>
			</Frame>
		</div>
	);

});

export default PageMainObject;
