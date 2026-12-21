import React, { forwardRef, useEffect, useRef, useState } from 'react';
import { EmptyState, Error, Icon, Loader, Title } from 'Component';
import * as I from 'Interface';
import { callPublisher, getPublisherOrigin, publisherError } from 'Lib/publisher';
import { type Publication } from 'Lib/publisherProtocol';

const PageMainSettingsDataPublish = forwardRef<I.PageRef, I.PageSettingsComponent>((props, ref) => {
	const { getId } = props;
	const { dateFormat } = S.Common;
	const lifetime = useRef<AbortController>(null);
	const [ list, setList ] = useState<Publication[]>([]);
	const [ connected, setConnected ] = useState(false);
	const [ loading, setLoading ] = useState(true);
	const [ error, setError ] = useState('');

	const load = async (signal: AbortSignal) => {
		try {
			const server = await getPublisherOrigin();
			if (signal.aborted) return;
			setConnected(Boolean(server));
			if (!server) return;
			const reply = await callPublisher({ type: 'list' });
			if (signal.aborted) return;
			if (reply.status === 200) setList(reply.publications.sort((a, b) => b.updatedAt - a.updatedAt));
			else setError(publisherError(reply.status));
		} catch {
			if (!signal.aborted) setError(translate('marginPublishRequestError'));
		} finally {
			if (!signal.aborted) setLoading(false);
		};
	};

	const onRemove = async (item: Publication) => {
		const signal = lifetime.current?.signal;
		if (!signal || signal.aborted) return;
		setError('');
		try {
			const reply = await callPublisher({ type: 'remove', spaceId: item.spaceId, objectId: item.objectId, revision: item.revision });
			if (signal.aborted) return;
			if (reply.status === 409 || reply.status === 204) await load(signal);
			if (!signal.aborted && reply.status !== 204) setError(publisherError(reply.status));
		} catch {
			if (!signal.aborted) setError(translate('marginPublishRequestError'));
		};
	};

	const onMore = (item: Publication) => {
		const element = `#${getId()} #margin-publication-${item.id}`;
		const options = [
			{ id: 'view', name: translate('menuPublishButtonView') },
			{ id: 'copy', name: translate('menuPublishButtonCopy') },
			{ id: 'remove', name: translate('menuPublishButtonUnpublish'), color: 'destructive' },
		];
		S.Menu.open('select', {
			element,
			horizontal: I.MenuDirection.Right,
			data: { options, onSelect: (e: any, option: { id: string }) => {
				switch (option.id) {
					case 'view': Action.openUrl(item.url); break;
					case 'copy': U.Common.copyToast(translate('commonLink'), item.url); break;
					case 'remove': void onRemove(item); break;
				};
			} },
		});
	};

	useEffect(() => {
		const controller = new AbortController();
		lifetime.current = controller;
		void load(controller.signal);
		return () => controller.abort();
	}, []);

	return (
		<>
			<Title text={translate('popupSettingsDataManagementDataPublishTitle')} />
			{loading ? <Loader /> : null}
			<Error text={error} />
			{list.length ? (
				<div className="items">
					<div className="row isHead">
						<div className="col colObject">{translate('commonObject')}</div>
						<div className="col colDate">{translate('popupSettingsDataManagementDataPublishDate')}</div>
						<div className="col colMore" />
					</div>
					{list.map(item => (
						<div className="row" key={item.id}>
							<div className="col colObject"><a href={item.url} onClick={e => { e.preventDefault(); Action.openUrl(item.url); }}>{item.title}</a></div>
							<div className="col colDate">{U.Date.dateWithFormat(dateFormat, item.updatedAt)}</div>
							<div className="col colMore"><Icon id={`margin-publication-${item.id}`} name="common/more" className="more" withBackground={true} onClick={() => onMore(item)} /></div>
						</div>
					))}
				</div>
			) : !loading && !error ? <EmptyState text={translate(connected ? 'popupSettingsDataManagementDataPublishEmpty' : 'marginPublishSettingsEmpty')} /> : null}
		</>
	);
});

export default PageMainSettingsDataPublish;
