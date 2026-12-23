import React from 'react';
import { Icon } from 'Component';
import { useDeskUnread } from 'Lib/serviceDesk';

const DeskEntry = ({ compact }: { compact: boolean }) => {
	const accountId = S.Auth.account?.id || '';
	const unread = useDeskUnread(accountId);
	const active = keyboard.getMatch(false).params.action === 'service-desk';
	if (!accountId) return null;
	return (
		<button className="marginDeskEntry" type="button" aria-label={translate('marginDeskTitle')} aria-current={active ? 'page' : undefined}
			title={translate('marginDeskTitle')} onClick={() => U.Router.go('/main/service-desk', {})}>
			<Icon name="type/briefcase" />
			{compact ? null : <span className="deskEntryLabel">{translate('marginDeskTitle')}</span>}
			{unread ? <span className="deskBadge" aria-label={translate('marginDeskUnread') + ': ' + unread}>{unread > 99 ? '99+' : unread}</span> : null}
		</button>
	);
};

export default DeskEntry;
