import React, { useEffect, useState } from 'react';
import { Label, IconObject } from 'Component';
import { FilterCondition, ObjectLayout } from 'Interface';
import { dispatcher } from 'Lib/api/dispatcher';
import { focus } from 'Lib/focus';
import { unlinkedMentions } from 'Lib/logseq/mentions';
import { Rpc_Object_Show_Response_Error_Code as ShowError } from 'Proto/pb/protos/commands';

type Source = { id: string; name: string; oldAnytypeID?: string };
type Result = { object: Source; mentions: ReturnType<typeof unlinkedMentions> };

const LogseqMentions = ({ rootId, spaceId, targets, sourcePages }: {
	rootId: string; spaceId: string; targets: (Source & { spaceId: string })[]; sourcePages: string[];
}) => {
	const [ results, setResults ] = useState<Result[]>([]);
	const [ state, setState ] = useState<'loading' | 'ready' | 'error'>('loading');
	const [ refresh, setRefresh ] = useState(0);
	const targetKey = JSON.stringify(targets.filter(target => target.spaceId === spaceId).map(({ id, name }) => ({ id, name })));
	const sourceKey = JSON.stringify(sourcePages);

	useEffect(() => {
		if (!spaceId) return;
		const activeTargets: Source[] = JSON.parse(targetKey);
		const names = [...new Set(activeTargets.map(target => target.name?.trim().toLowerCase()).filter(Boolean))];
		const excluded = new Set(activeTargets.map(target => target.id));
		if (!names.length) return;
		let current = true;
		setState('loading');
		setResults([]);
		const load = async () => {
			const candidates = new Map<string, Source>();
			const filters = [
				{ relationKey: 'resolvedLayout', condition: FilterCondition.In, value: [ObjectLayout.Page, ObjectLayout.Note, ObjectLayout.Task] },
				{ relationKey: 'isArchived', condition: FilterCondition.NotEqual, value: true },
				{ relationKey: 'isDeleted', condition: FilterCondition.NotEqual, value: true },
			];
			const keys = [...J.Relation.default, 'oldAnytypeID'];
			// Look up a term that every literal match must contain, then check the full title in the actual blocks.
			const terms = new Set(names.map(name => name.match(/[\p{L}\p{N}]+/gu)?.reduce((longest, term) => (
				term.length > longest.length ? term : longest
			), '') || name));
			for (const term of terms) {
				const limit = 50;
				for (let offset = 0; current; offset += limit) {
					const records = await new Promise<Source[]>((resolve, reject) => {
						C.ObjectSearchWithMeta(spaceId, filters, [], keys, term, offset, limit, message => {
							message.error.code ? reject(Error(message.error.description)) : resolve(message.records);
						});
					});
					for (const row of records) {
						if (row.id && row.id !== rootId && !excluded.has(row.id) && !/-view-object$|^logseq-views$/.test(row.oldAnytypeID || '')) candidates.set(row.id, row);
					}
					if (records.length < limit) break;
				}
			}
			const found: Result[] = [];
			const rows = [...candidates.values()];
			const sourceIds = new Set<string>(JSON.parse(sourceKey));
			for (let i = 0; current && i < rows.length; i += 4) {
				const batch = await Promise.all(rows.slice(i, i + 4).map(object => new Promise<Result>((resolve, reject) => {
					dispatcher.request('ObjectShow', { objectId: object.id, traceId: '', spaceId }, message => {
						if ([ShowError.NOT_FOUND, ShowError.OBJECT_DELETED].includes(message.error.code)) {
							resolve({ object, mentions: [] });
							return;
						}
						if (message.error.code) {
							reject(Error(message.error.description));
							return;
						}
						const mentions = unlinkedMentions(message.objectView.blocks, names, excluded, sourceIds, object.oldAnytypeID?.endsWith('-class-notes'));
						resolve({ object, mentions });
					});
				})));
				found.push(...batch.filter(row => row.mentions.length));
			}
			if (current) {
				setResults(found);
				setState('ready');
			}
		};
		void load().catch(() => { if (current) setState('error'); });
		return () => { current = false; };
	}, [rootId, spaceId, targetKey, sourceKey, refresh]);

	return (
		<div className="logseqMentions" onKeyDown={event => event.stopPropagation()}>
			<button className="button blank size24" type="button" disabled={state === 'loading'} onClick={() => setRefresh(refresh + 1)}>
				{translate('marginLogseqRefreshMentions')}
			</button>
			{state === 'loading' && <Label className="logseqMentionStatus" text={translate('marginLogseqSearchingMentions')} />}
			{state === 'error' && <Label className="logseqMentionStatus" text={translate('marginLogseqMentionsError')} />}
			{state === 'ready' && !results.length && <Label className="logseqMentionStatus" text={translate('marginLogseqNoMentions')} />}
			{results.map(({ object, mentions }) => (
				<section key={object.id}>
					<div className="logseqMentionTitle"><IconObject object={object} size={18} /><span>{object.name}</span></div>
					{mentions.map(mention => (
						<button key={mention.id} type="button" className="logseqMentionRow" onClick={event => {
							U.Object.openEvent(event, { ...object, spaceId }, {
								onRouteChange: () => window.setTimeout(() => focus.scroll(keyboard.isPopup(), mention.id), J.Constant.delay.route),
							});
						}}>{mention.text}</button>
					))}
				</section>
			))}
		</div>
	);
};

export default LogseqMentions;
