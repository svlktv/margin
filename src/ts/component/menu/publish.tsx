import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { Button, Error, Icon, Input, Label, Loader, Title } from 'Component';
import * as I from 'Interface';
import { hasReportAccess } from 'Lib/reportSpace';
import { callPublisher, connectPublisher, getPublisherOrigin, publisherError } from 'Lib/publisher';
import { type Publication } from 'Lib/publisherProtocol';
import { canShareProject, hasShareableSection, resolveSitePlan, type SitePlan } from 'Lib/siteScope';

const MenuPublish = forwardRef<I.MenuRef, I.Menu>((props, ref) => {
	const { param, close } = props;
	const { rootId, projectSpaceId, collection } = param.data;
	const space = projectSpaceId || S.Common.space;
	const accountId = S.Auth.account?.id;
	const spaceview = U.Space.getSpaceviewBySpaceId(space);
	const canPublish = U.Space.canMyParticipantWrite(space) && (!projectSpaceId || canShareProject(space));
	const lifetime = useRef<AbortController>(null);
	const busy = useRef(false);
	const [ section, setSection ] = useState(Boolean(collection));
	const kind = projectSpaceId ? 'project' : (section ? 'branch' : null);
	const target = { spaceId: space, objectId: projectSpaceId ? 'project' : (section ? `branch-${rootId}` : rootId) };
	const [ hasSection, setHasSection ] = useState(false);
	const [ site, setSite ] = useState<SitePlan>(null);
	const [ readingSite, setReadingSite ] = useState(false);
	const [ siteError, setSiteError ] = useState('');
	const [ origin, setOrigin ] = useState('');
	const [ address, setAddress ] = useState('');
	const [ token, setToken ] = useState('');
	const [ settings, setSettings ] = useState(false);
	const [ publication, setPublication ] = useState<Publication>(null);
	const [ loading, setLoading ] = useState(true);
	const [ error, setError ] = useState('');

	const load = async (signal: AbortSignal) => {
		if (!canPublish) return;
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
		if (projectSpaceId || collection || !rootId) return;
		const controller = new AbortController();
		setHasSection(false);
		void hasShareableSection(space, rootId).then(value => {
			if (!controller.signal.aborted) setHasSection(value);
		}).catch(() => undefined);
		return () => controller.abort();
	}, [ space, rootId, projectSpaceId, collection ]);

	useEffect(() => {
		const controller = new AbortController();
		setSite(null);
		setSiteError('');
		setReadingSite(Boolean(kind));
		if (kind) {
			void resolveSitePlan({ kind, spaceId: space, rootId }, controller.signal).then(result => {
				if (!controller.signal.aborted) setSite(result);
			}).catch(() => {
				if (!controller.signal.aborted) setSiteError(translate('marginSiteReadError'));
			}).finally(() => {
				if (!controller.signal.aborted) setReadingSite(false);
			});
		};
		return () => controller.abort();
	}, [ kind, space, rootId, accountId ]);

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
	}, [ space, target.objectId, accountId, canPublish ]);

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
		if (!canPublish || (kind && !site?.entries.length)) return;
		const { renderPublicationPage, renderPublicationSite } = await import('Lib/htmlExport');
		let pages;
		try {
			pages = kind ? await renderPublicationSite(site, signal) : [ await renderPublicationPage(space, rootId, signal) ];
		} catch (error) {
			if (!signal.aborted) setError(error.message === translate('marginPublishRestricted') ? error.message : translate('marginExportHtmlError'));
			return;
		};
		if (signal.aborted || S.Auth.account?.id !== accountId) return;
		const result = await callPublisher({ type: 'publish', ...target, revision: publication?.revision || null, pages });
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
		if (kind) {
			void execute(async signal => {
				const { downloadSite } = await import('Lib/htmlExport');
				if (!site) return;
				try {
					await downloadSite(site, signal);
					if (!signal.aborted) close();
				} catch {
					if (!signal.aborted) setError(translate('marginExportHtmlError'));
				};
			});
			return;
		};
		S.Popup.open('export', { data: { objectIds: [ rootId ], allowHtml: true } });
		close();
	};

	const onSwitchScope = () => {
		if (busy.current) return;
		setSite(null);
		setPublication(null);
		setError('');
		setLoading(true);
		setReadingSite(!section);
		setSection(!section);
	};

	const pending = loading || readingSite;

	const onShareSpace = () => {
		Action.openSpaceShare(analytics.route.menuPublish);
		close();
	};

	return (
		<>
			<div className="menuHeader">
				<Title text={projectSpaceId ? (spaceview?.name || translate('marginProjectSite')) : translate('menuPublishTitle')} />
				{canPublish && origin && !settings && !pending ? <Button color="blank" size={28} text={translate('commonSettings')} onClick={() => setSettings(true)} /> : null}
			</div>
			{pending ? <div className="buttons"><Loader /></div> : null}
			{kind && !readingSite && site?.entries.length ? (
				<details className="shareContents">
					<summary>{U.String.sprintf(translate('marginShareContents'), site.entries.length)}</summary>
					<ul>{site.entries.map(entry => <li key={entry.id} style={{ paddingInlineStart: Math.min(entry.depth, 6) * 12 }}>{entry.title}</li>)}</ul>
				</details>
			) : null}
			{kind && site && !site.entries.length ? <Label className="publicationNote" text={translate('marginShareEmpty')} /> : null}
			{canPublish && !pending && settings ? (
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
			{canPublish && !pending && !settings && !origin && (!kind || Boolean(site?.entries.length)) ? (
				<Button size={36} text={translate('marginPublishSetup')} onClick={() => setSettings(true)} />
			) : null}
			{canPublish && !pending && !settings && origin && (!kind || Boolean(publication) || Boolean(site?.entries.length)) ? (
				<>
					{publication ? (
						<div className="publicationLink">
							<a className="shareAction" href={publication.url} onClick={e => { e.preventDefault(); Action.openUrl(publication.url); }}>
								<Icon name="arrow/upRight" size={16} color="default" />
								{translate('menuPublishButtonView')}
							</a>
							<button type="button" className="shareAction" onClick={() => U.Common.copyToast(translate('commonLink'), publication.url)}>
								<Icon name="menu/action/copyLink" size={16} color="default" />
								{translate('menuPublishButtonCopy')}
							</button>
						</div>
					) : <Label className="publicationNote" text={translate('marginPublishPublicNote')} />}
					<div className="buttons">
						{!kind || Boolean(site?.entries.length) ? <Button size={36} text={translate(publication ? 'commonUpdate' : 'menuPublishButtonPublish')} onClick={onPublish} /> : null}
						{publication ? <Button size={36} color="blank" text={translate('menuPublishButtonUnpublish')} onClick={onRemove} /> : null}
					</div>
				</>
			) : null}
			<Error text={error} />
			<Error text={siteError} />
			<div className="shareActions">
				{!kind && spaceview && !spaceview.isPersonal && !spaceview.isOneToOne && !hasReportAccess(space) ? (
					<button type="button" className="shareAction" onClick={onShareSpace}>
						<Icon name="publish/member" color="default" />
						{translate('popupSettingsSpaceIndexShareShareTitle')}
					</button>
				) : null}
				{hasSection && !pending ? (
					<button type="button" className="shareAction" onClick={onSwitchScope}>
						<Icon name="menu/action/collection" color="default" />
						{translate(section ? 'marginShareOnlyPage' : 'marginShareSection')}
					</button>
				) : null}
				{!kind || (!pending && Boolean(site?.entries.length)) ? (
					<button type="button" className="shareAction" onClick={onExport}>
						<Icon name="publish/export" color="default" />
						{translate(kind ? 'marginExportSite' : 'popupExportTitle')}
					</button>
				) : null}
			</div>
		</>
	);
});

export default MenuPublish;
