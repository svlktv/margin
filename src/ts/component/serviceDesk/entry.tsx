import { useCommonSpace } from 'Lib/commonSpace';
import React from 'react';
import { useLocation } from 'react-router-dom';
import { Icon } from 'Component';
import { useDeskUnread } from 'Lib/serviceDesk';

const DeskEntry = ({ compact }: { compact: boolean }) => {
	const accountId = S.Auth.account?.id || '';
	useCommonSpace(accountId);
	const unread = useDeskUnread(accountId);
	const { pathname } = useLocation();
	const active = pathname.split('/')[2] === 'service-desk';
	if (!accountId) return null;
	return (
		<button className="marginDeskEntry" type="button" aria-label={translate('marginDeskTitle')} aria-current={active ? 'page' : undefined}
			title={translate('marginDeskTitle')} onClick={() => U.Router.go('/main/service-desk', {})}>
			<Icon name="type/ticket" />
			{compact ? null : <span className="deskEntryLabel">{translate('marginDeskTitle')}</span>}
			{unread ? <span className="deskBadge" aria-label={translate('marginDeskUnread') + ': ' + unread}>{unread > 99 ? '99+' : unread}</span> : null}
		</button>
	);
};

export default DeskEntry;
