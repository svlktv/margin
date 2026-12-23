import React, { useState } from 'react';
import { Icon } from 'Component';
import { connectDesk, deskDefaultOrigin } from 'Lib/serviceDesk';

const DeskConnection = ({ accountId }: { accountId: string }) => {
	const origin = deskDefaultOrigin();
	const [ address, setAddress ] = useState(origin);
	const [ key, setKey ] = useState('');
	const [ error, setError ] = useState('');
	const [ pending, setPending ] = useState(false);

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
			<Icon name="type/briefcase" className="deskConnectionIcon" />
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
