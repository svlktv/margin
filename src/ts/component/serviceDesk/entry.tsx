import { useDeskAccess } from 'Lib/web/hosted';
import { useCommonSpace } from 'Lib/commonSpace';
import React from 'react';
import { useLocation } from 'react-router-dom';
import { Icon } from 'Component';
import { useDeskUnread } from 'Lib/serviceDesk';

const DeskEntry = ({ compact }: { compact: boolean }) => {
	const accountId = S.Auth.account?.id || '';
	useCommonSpace(accountId);
	const allowed = useDeskAccess();
	const { unread, needsReply } = useDeskUnread(allowed ? accountId : '');
	const { pathname } = useLocation();
	const active = pathname.split('/')[2] === 'service-desk';
	if (!accountId || !allowed) return null;
	const urgent = !!needsReply.length;
	const label = translate(urgent ? 'marginDeskReplyNeeded' : 'marginDeskTitle');
	return (
		<button className={'marginDeskEntry' + (urgent ? ' needsReply' : '')} type="button" aria-label={translate('marginDeskTitle')} aria-current={active ? 'page' : undefined}
			title={label} onClick={() => U.Router.go('/main/service-desk', {})}>
			<Icon name="type/ticket" />
			{compact ? null : <span className="deskEntryLabel">{label}</span>}
			{urgent ? <span className="deskBadge" role="status" aria-label={label}>!</span> : unread ? <span className="deskBadge" aria-label={translate('marginDeskUnread') + ': ' + unread}>{unread > 99 ? '99+' : unread}</span> : null}
		</button>
	);
};

export default DeskEntry;
