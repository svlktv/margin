import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { Button, Error, Icon, Input, Label, Loader, Title } from 'Component';
import * as I from 'Interface';
import { hasReportAccess } from 'Lib/reportSpace';
import { callPublisher, connectPublisher, getPublisherOrigin, publisherError } from 'Lib/publisher';
import { type Publication } from 'Lib/publisherProtocol';

const MenuPublish = forwardRef<I.MenuRef, I.Menu>((props, ref) => {
	const { param, close } = props;
	const { rootId } = param.data;
	const { space } = S.Common;
	const accountId = S.Auth.account?.id;
	const spaceview = U.Space.getSpaceview();
	const target = { spaceId: space, objectId: rootId };
	const lifetime = useRef<AbortController>(null);
	const busy = useRef(false);
	const [ origin, setOrigin ] = useState('');
	const [ address, setAddress ] = useState('');
	const [ token, setToken ] = useState('');
	const [ settings, setSettings ] = useState(false);
	const [ publication, setPublication ] = useState<Publication>(null);
	const [ loading, setLoading ] = useState(true);
	const [ error, setError ] = useState('');

	const load = async (signal: AbortSignal) => {
		const server = await getPublisherOrigin();
		if (signal.aborted) return;
		setOrigin(server);
		setAddress(server);
		setPublication(null);
		if (!server) return;
		const result = await callPublisher({ type: 'status', ...target });
		if (signal.aborted) return;
		if (result.status === 401) setSettings(true);
		if (result.status === 200) setPublication(result.publication);
		else if (result.status !== 404) setError(publisherError(result.status));
	};

	useEffect(() => {
		const controller = new AbortController();
		lifetime.current = controller;
		setLoading(true);
		void load(controller.signal).catch(() => {
			if (!controller.signal.aborted) setError(translate('marginPublishRequestError'));
		}).finally(() => {
			if (!controller.signal.aborted) setLoading(false);
		});
		return () => controller.abort();
	}, [ space, rootId, accountId ]);

	const execute = async (action: (signal: AbortSignal) => Promise<void>) => {
		const signal = lifetime.current?.signal;
		if (!signal || signal.aborted || busy.current) return;
		busy.current = true;
		setLoading(true);
		setError('');
		try {
			await action(signal);
		} catch {
			if (!signal.aborted) setError(translate('marginPublishRequestError'));
		} finally {
			busy.current = false;
			if (!signal.aborted) setLoading(false);
		};
	};

	const onConnect = () => execute(async signal => {
		try {
			await connectPublisher(address, token);
		} catch (error) {
			if (!signal.aborted) setError(error.message);
			return;
		};
		if (signal.aborted) return;
		setToken('');
		setSettings(false);
		await load(signal);
	});

	const onPublish = () => execute(async signal => {
		const { renderPublicationPage } = await import('Lib/htmlExport');
		const page = await renderPublicationPage(space, rootId, signal);
		if (signal.aborted || S.Auth.account?.id !== accountId) return;
		const result = await callPublisher({ type: 'publish', ...target, revision: publication?.revision || null, pages: [ page ] });
		if (signal.aborted) return;
		if (result.status === 200) {
			setPublication(result.publication);
		} else {
			if (result.status === 409) await load(signal);
			if (!signal.aborted) setError(publisherError(result.status));
		};
	});

	const onRemove = () => execute(async signal => {
		if (!publication) return;
		const result = await callPublisher({ type: 'remove', ...target, revision: publication.revision });
		if (signal.aborted) return;
		if (result.status === 204) {
			setPublication(null);
		} else {
			if (result.status === 409) await load(signal);
			if (!signal.aborted) setError(publisherError(result.status));
		};
	});

	const onExport = () => {
		S.Popup.open('export', { data: { objectIds: [ rootId ], allowHtml: true } });
		close();
	};

	const onShareSpace = () => {
		Action.openSpaceShare(analytics.route.menuPublish);
		close();
	};

	return (
		<>
			<div className="menuHeader">
				<Title text={translate('menuPublishTitle')} />
				{origin && !settings && !loading ? <Button color="blank" size={28} text={translate('commonChange')} onClick={() => setSettings(true)} /> : null}
			</div>
			{loading ? <div className="buttons"><Loader /></div> : null}
			{!loading && settings ? (
				<>
					<Label className="small" text={translate('marginPublishAddress')} />
					<Input id="margin-publish-address" type="url" size={36} placeholder="https://notes.example.org" value={address} onChange={(e, value) => setAddress(value)} />
					<Label className="small" text={translate('marginPublishToken')} />
					<Input id="margin-publish-token" type="password" autoComplete="new-password" size={36} value={token} onChange={(e, value) => setToken(value)} />
					<div className="buttons">
						<Button size={36} text={translate('marginPublishConnect')} onClick={onConnect} />
						<Button size={36} color="blank" text={translate('commonCancel')} onClick={() => { setToken(''); setError(''); setSettings(false); }} />
					</div>
				</>
			) : null}
			{!loading && !settings && !origin ? (
				<Button size={36} text={translate('marginPublishSetup')} onClick={() => setSettings(true)} />
			) : null}
			{!loading && !settings && origin ? (
				<>
					{publication ? (
						<div className="publicationLink">
							<a href={publication.url} onClick={e => { e.preventDefault(); Action.openUrl(publication.url); }}>{publication.url}</a>
							<Button color="blank" size={28} text={translate('commonCopy')} onClick={() => U.Common.copyToast(translate('commonLink'), publication.url)} />
						</div>
					) : <Label className="publicationNote" text={translate('marginPublishPublicNote')} />}
					<div className="buttons">
						<Button size={36} text={translate(publication ? 'commonUpdate' : 'menuPublishButtonPublish')} onClick={onPublish} />
						{publication ? <Button size={36} color="blank" text={translate('menuPublishButtonUnpublish')} onClick={onRemove} /> : null}
					</div>
				</>
			) : null}
			<Error text={error} />
			<div className="shareActions">
				{spaceview && !spaceview.isPersonal && !spaceview.isOneToOne && !hasReportAccess(space) ? (
					<button type="button" className="shareAction" onClick={onShareSpace}>
						<Icon name="publish/member" color="default" />
						{translate('popupSettingsSpaceIndexShareShareTitle')}
					</button>
				) : null}
				<button type="button" className="shareAction" onClick={onExport}>
					<Icon name="publish/export" color="default" />
					{translate('popupExportTitle')}
				</button>
			</div>
		</>
	);
});

export default MenuPublish;
