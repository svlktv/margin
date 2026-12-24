import React, { useEffect } from 'react';
import { Icon } from 'Component';
import * as I from 'Interface';
import DeskConnection from '../../serviceDesk/connection';
import DeskWorkspace from '../../serviceDesk/workspace';
import { useDeskPageAccess, useDeskSession } from 'Lib/serviceDesk';
import '../../../../scss/component/serviceDesk.scss';

const PageServiceDesk = () => {
	const accountId = S.Auth.account?.id || '';
	const allowed = useDeskPageAccess();
	const session = useDeskSession(allowed ? accountId : '');
	const routeId = keyboard.getMatch(false).params.id;
	const id = /^\d+$/.test(routeId || '') ? Number(routeId) : undefined;

	useEffect(() => {
		if (!allowed) return;
		const { subPage } = S.Common.getLeftSidebarState();
		const expanded = !sidebar.getData(I.SidebarPanel.SubLeft).isClosed;
		sidebar.leftPanelSubPageClose(false, false);
		sidebar.rightPanelClose(false, false);
		return () => {
			if (expanded && subPage) {
				window.setTimeout(() => {
					const { action } = keyboard.getMatch(false).params;
					if (action !== 'service-desk' && action !== 'settings') sidebar.leftPanelSubPageOpen(subPage, false, false);
				}, 0);
			};
		};
	}, [ allowed ]);

	if (!allowed) return null;

	return session ? (
		<DeskWorkspace key={[ accountId, session.user.id, session.user.role ].join('/')} accountId={accountId} user={session.user} unread={session.unread} needsReply={session.needsReply} id={id} entry={routeId} />
	) : (
		<div className="marginDesk">
			<header className="deskHeader">
				<button className="deskIconButton" type="button" aria-label={translate('marginDeskChannels')}
					onClick={() => sidebar.toggle(I.SidebarPanel.Left)}><Icon name="widget/sidebarToggle" /></button>
				<Icon name="type/ticket" /><span>{translate('marginDeskTitle')}</span>
			</header>
			<DeskConnection key={accountId} accountId={accountId} />
		</div>
	);
};

export default PageServiceDesk;
