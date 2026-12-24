import React, { useState } from 'react';
import { Loader, Icon } from 'Component';
import { connectDesk, deskDefaultOrigin, restoreDesk, useTeamError } from 'Lib/serviceDesk';

const DeskConnection = ({ accountId }: { accountId: string }) => {
	const origin = deskDefaultOrigin();
	const teamError = useTeamError(accountId);
	const [ address, setAddress ] = useState(origin);
	const [ key, setKey ] = useState('');
	const [ error, setError ] = useState('');
	const [ pending, setPending ] = useState(false);

	if (origin) {
		return teamError ? <div className="marginDeskForm marginDeskConnection" role="alert">
			<p>{teamError}</p>
			<button className="button blank size32" type="button" onClick={() => void restoreDesk(accountId)}>{translate('marginDeskRefresh')}</button>
		</div> : <Loader />;
	};

	return (
		<form className="marginDeskForm marginDeskConnection" onSubmit={async event => {
			event.preventDefault();
			if (pending) return;
			setError('');
			setPending(true);
			try {
				await connectDesk(accountId, address, key);
				setKey('');
			} catch (error) {
				setError(error.message);
			} finally {
				setPending(false);
			};
		}}>
			<Icon name="type/ticket" className="deskConnectionIcon" />
			<h2>{translate('marginDeskConnect')}</h2>
			<p>{translate('marginDeskConnectHint')}</p>
			{!origin ? <label>{translate('marginDeskAddress')}<input type="url" required value={address} onChange={event => setAddress(event.target.value)} placeholder="https://margin.example.org" /></label> : null}
			<label>{translate('marginDeskAccessKey')}<input type="password" autoComplete="off" required value={key} onChange={event => setKey(event.target.value)} /></label>
			{error ? <div role="alert" className="deskError">{error}</div> : null}
			<button className="button black size32" type="submit" disabled={pending}>{translate('marginDeskConnect')}</button>
		</form>
	);
};

export default DeskConnection;
