import { dispatcher } from '../api/dispatcher';
import { teamServer } from '../web/hosted';
import { BlockPosition, BlockType } from '../../interface/block';
import { FilterCondition } from '../../interface/block/dataview';
import { ObjectLayout, RelationType } from '../../interface/object';
import { convertGraph } from './convert';
import type { QueryFilter } from './query';

type Conversion = ReturnType<typeof convertGraph>;
type Record = { id: string; oldAnytypeID: string; sourceFilePath?: string; relationKey?: string; isArchived?: boolean };
type Block = { id: string; type?: BlockType; fields?: object; content?: any };
type SavedBlock = {
	id: string; fields?: object; link?: { targetBlockId: string };
	dataview?: { views: { id: string; name: string; type: number; filters: QueryFilter[];
		sorts: { id: string; RelationKey: string; type: number; format: number }[];
		relations: { key: string; isVisible: boolean; width: number }[] }[] };
};
type Candidate = {
	id: string; fallback: string; name: string; blocks: SavedBlock[]; sources: string[];
	dependencies: Map<string, () => Promise<string>>;
};
const indexId = 'logseq-views';
const marker = (id: string) => 'margin-logseq-repair/' + id;

export class RepairBusy extends Error {}
export class RepairMismatch extends Error {}

function request<T> (call: (done: (message: T & { error: { code: number; description?: string } }) => void) => void) {
	return new Promise<T>((resolve, reject) => call(message => {
		message.error.code ? reject(Error(message.error.description)) : resolve(message);
	}));
}

async function withLease<T> (space: string, run: (renew: () => Promise<void>) => Promise<T>) {
	if (!teamServer) {
		const work = () => run(async () => {});
		return navigator.locks ? navigator.locks.request('logseq-repair:' + space, work) : work();
	}
	const send = (method: string, token?: string) => fetch('/team/logseq-repair', {
		method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ space, token }),
	});
	const lease = await send('POST');
	if (lease.status === 409) throw new RepairBusy();
	if (!lease.ok) throw Error('Could not reserve the Logseq repair');
	const { token } = await lease.json();
	let renewed = Date.now();
	const renew = async () => {
		if (Date.now() - renewed < 30_000) return;
		if (!(await send('POST', token)).ok) throw new RepairBusy();
		renewed = Date.now();
	};
	try {
		return await run(renew);
	} finally {
		await send('DELETE', token).catch(() => {});
	}
}

function show (space: string, id: string) {
	return request<{ objectView: { blocks: Block[] } }>(done =>
		dispatcher.request('ObjectShow', { spaceId: space, objectId: id, traceId: '' }, done));
}

async function existingObjects (space: string) {
	const bySource = new Map<string, Record>();
	const ambiguous = new Set<string>();
	const keys = ['id', 'oldAnytypeID', 'sourceFilePath', 'relationKey', 'isArchived'];
	const filters = [{ relationKey: 'oldAnytypeID', condition: FilterCondition.NotEmpty, value: null }];
	for (let offset = 0;;) {
		const { records } = await request<{ records: Record[] }>(done => C.ObjectSearch(space, filters, [], keys, '', offset, 250, done));
		if (!records.length) break;
		for (const item of records) {
			if (!item.oldAnytypeID || ambiguous.has(item.oldAnytypeID)) continue;
			if (bySource.has(item.oldAnytypeID)) {
				bySource.delete(item.oldAnytypeID);
				ambiguous.add(item.oldAnytypeID);
			} else {
				bySource.set(item.oldAnytypeID, item);
			}
		}
		offset += records.length;
	}
	return { bySource, ambiguous };
}

function createPage (space: string, source: string, details: object) {
	return request<{ objectId: string }>(done => C.ObjectCreate({
		...details, oldAnytypeID: source, sourceFilePath: marker(source),
	}, [], '', 'ot-page', space, done));
}

function createBlock (context: string, target: string, block: Block) {
	return request<{ blockId: string }>(done => C.BlockCreate(context, target, BlockPosition.Bottom, block, done));
}

function references (filters: QueryFilter[]): string[] {
	return filters.flatMap(filter => filter.nestedFilters ? references(filter.nestedFilters)
		: filter.format === RelationType.Object && Array.isArray(filter.value) ? filter.value : []);
}

export function remapSavedFilter (filter: QueryFilter, relation: (key: string) => string, object: (id: string) => string): any {
	return {
		...filter,
		relationKey: filter.RelationKey ? relation(filter.RelationKey) : '',
		value: filter.format === RelationType.Object && Array.isArray(filter.value) ? filter.value.map(object) : filter.value,
		nestedFilters: filter.nestedFilters?.map(child => remapSavedFilter(child, relation, object)),
	};
}

export function repairLogseqViews (space: string, conversion: Conversion) {
	return withLease(space, async renew => {
		const { docs, viewTargetAncestors } = conversion;
		const { bySource, ambiguous } = await existingObjects(space);
		const index = bySource.get(indexId);
		if (!index || index.isArchived) throw new RepairMismatch();
		const indexBlocks = (await show(space, index.id)).objectView.blocks;
		const imported = (docs.get(indexId)?.snapshot.data.blocks || []) as SavedBlock[];
		const known = new Set(imported.flatMap(block => block.link ? [block.link.targetBlockId] : []));
		const fallbacks = indexBlocks.filter(block => block.id.endsWith('-view-object-source'));
		const linked = new Set(indexBlocks.flatMap(block => block.type === BlockType.Link ? [block.content.targetBlockId] : []));
		const matching = fallbacks.filter(block => known.has(block.id.slice(0, -'-source'.length)));
		if (!matching.length && ![...known].some(id => linked.has(bySource.get(id)?.id))) throw new RepairMismatch();
		const active = (id: string) => {
			const item = bySource.get(id);
			return item && !item.isArchived ? item.id : '';
		};
		const relation = (key: string) => {
			const doc = 'logseq-property-' + key;
			if (!docs.has(doc)) return key;
			return active(doc) ? bySource.get(doc).relationKey || '' : '';
		};
		const stats = { repaired: 0, already: 0, skipped: fallbacks.length - matching.length };
		const plans: Candidate[] = [];

		for (const fallback of matching) {
			const id = fallback.id.slice(0, -'-source'.length);
			if (linked.has(active(id)) || indexBlocks.some(block => block.id === id + '-link' && block.type === BlockType.Link)) {
				stats.already++;
				continue;
			}
			const data = docs.get(id).snapshot.data;
			const blocks = (data.blocks as SavedBlock[]).slice(1);
			const view = blocks.find(block => block.dataview)?.dataview.views[0];
			const sources = (data.details as { setOf?: string[] }).setOf || [];
			const filterKeys = view?.filters.map(filter => filter.RelationKey).filter(Boolean) || [];
			if (ambiguous.has(id) || bySource.get(id)?.isArchived || sources.some(source => !active(source))
				|| [...filterKeys, ...(view?.sorts || []).map(sort => sort.RelationKey)].some(key => !relation(key))) {
				stats.skipped++;
				continue;
			}
			const dependencies = new Map<string, () => Promise<string>>();
			const required = [...blocks.flatMap(block => block.link ? [block.link.targetBlockId] : []), ...references(view?.filters || [])];
			let canRepair = true;
			for (const source of new Set(required)) {
				if (active(source)) continue;
				if (ambiguous.has(source) || bySource.has(source)) {
					canRepair = false;
					break;
				}
				const definition = docs.get(source);
				if (definition?.sbType === 528 && source === conversion.templateSourceId) {
					const { name } = definition.snapshot.data.details as { name: string };
					dependencies.set(source, async () => (await request<{ objectId: string }>(done => C.ObjectCreateObjectType({
						name, recommendedLayout: ObjectLayout.Page, oldAnytypeID: source, sourceFilePath: marker(source),
					}, [], space, done))).objectId);
					continue;
				}
				let origin: { id: string; block: Block };
				for (const parent of viewTargetAncestors.get(source) || []) {
					if (!active(parent)) continue;
					const id = active(parent);
					const blocks = (await show(space, id)).objectView.blocks;
					const block = blocks.find(block => block.id === source + '-block' && block.type === BlockType.Text);
					if (block) {
						origin = { id, block };
						break;
					}
				}
				if (!origin || !definition) {
					canRepair = false;
					break;
				}
				dependencies.set(source, async () => {
					const { name } = definition.snapshot.data.details as { name: string };
					const result = await createPage(space, source, {
						name: origin.block.content.text || name, createdInContext: origin.id, createdInContextRef: origin.block.id,
					});
					return result.objectId;
				});
			}
			if (canRepair) plans.push({ id, fallback: fallback.id, name: (data.details as { name: string }).name, blocks, sources, dependencies });
			else stats.skipped++;
		}

		for (const plan of plans) {
			await renew();
			for (const [source, create] of plan.dependencies) {
				if (active(source)) continue;
				await renew();
				const id = await create();
				if (!id) throw Error('Could not create the Logseq view source');
				bySource.set(source, { id, oldAnytypeID: source, sourceFilePath: marker(source) });
			}
			const existing = bySource.get(plan.id);
			const details = { name: plan.name, oldAnytypeID: plan.id, sourceFilePath: marker(plan.id) };
			await renew();
			const id = existing?.id || (await (plan.sources.length
				? request<{ objectId: string }>(done => C.ObjectCreateSet(plan.sources.map(active), details, '', space, done))
				: createPage(space, plan.id, details))).objectId;
			if (!id) throw Error('Could not create the Logseq view');
			if (!existing || existing.sourceFilePath === marker(plan.id)) {
				const blocks = (await show(space, id)).objectView.blocks;
				for (const block of plan.blocks) {
					if (block.link && !blocks.some(item => item.id === block.id)) {
						await renew();
						await createBlock(id, '', { id: block.id, type: BlockType.Link, fields: block.fields,
							content: { targetBlockId: active(block.link.targetBlockId) } });
					} else if (block.dataview) {
						const dataview = blocks.find(item => item.type === BlockType.Dataview);
						const native = dataview?.content.views?.[0];
						if (!native) throw Error('Missing native Logseq query');
						const view = block.dataview.views[0];
						await renew();
						await request(done => C.BlockDataviewViewUpdate(id, dataview.id, native.id, {
							...native, name: view.name, type: view.type,
							relations: view.relations.map(item => ({ ...item, relationKey: relation(item.key) })),
						}, done));
						// Heart updates filters and sorts through their own commands.
						for (const filter of view.filters) {
							if (native.filters.some(item => item.id === filter.id)) continue;
							await renew();
							await request(done => C.BlockDataviewFilterAdd(id, dataview.id, native.id, remapSavedFilter(filter, relation, active), done));
						}
						for (const sort of view.sorts) {
							const next = { ...sort, relationKey: relation(sort.RelationKey), includeTime: sort.format === RelationType.Date };
							const current = native.sorts.find(item => item.relationKey === next.relationKey);
							if (current?.id === next.id) continue;
							await renew();
							await request(done => current
								? C.BlockDataviewSortReplace(id, dataview.id, native.id, current.id, next, done)
								: C.BlockDataviewSortAdd(id, dataview.id, native.id, next, done));
						}
					}
				}
			}
			await renew();
			await createBlock(index.id, plan.fallback, {
				id: plan.id + '-link', type: BlockType.Link, content: { targetBlockId: id },
			});
			stats.repaired++;
		}
		return stats;
	});
}
