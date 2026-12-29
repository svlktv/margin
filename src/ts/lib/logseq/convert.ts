import type { Entity, Graph } from './database';
import { ident, indexGraph, refs, text, title, uuid, value, values } from './graph';
import { QueryFilter, importableFilters, relativeDateFilter, simpleQuery } from './query';
import { ObjectLayout, RelationType } from '../../interface/object';
import { MarkType, TextStyle } from '../../interface/block/text';
import { FilterCondition } from '../../interface/block/dataview';
import transit from 'transit-js';

const KIND = { page: 16, type: 528, property: 521, option: 529 };
const TAGS = 'logseqtags';
const LINKS = 'logseqlinks';
const DIRECT_LINKS = 'logseqdirectlinks';
const IMPORTED = 'logseqimported';
const JOURNAL = 'logseqjournal';
const DATE = 'logseqdate';
const NODE_KIND = 'logseqnodekind';

type Block = { id: string; childrenIds?: string[]; [key: string]: unknown };
type Document = { sbType: number; snapshot: { data: Record<string, unknown> } };
type Property = { id: string; key: string; name: string; format: RelationType; multiple?: boolean };

interface Labels {
	tags: string; links: string; directLinks?: string; imported: string; journal: string; date: string; journalType: string;
	missingFile: string; queries: string; unresolvedQuery: string; status: string;
}

const propertyFormat = (type: string): RelationType => {
	switch (type) {
		case ':checkbox': return RelationType.Checkbox;
		case ':datetime': return RelationType.Date;
		case ':number': case ':raw-number': return RelationType.Number;
		case ':url': return RelationType.Url;
		case ':node': case ':page': case ':entity': case ':class': return RelationType.Object;
		default: return RelationType.LongText;
	}
};

const date = (input: unknown) => {
	if (input instanceof Date) return input.getTime() / 1000;
	const str = String(input ?? '');
	const day = /^(\d{4})(\d{2})(\d{2})$/.exec(str);
	if (day) return Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3])) / 1000;
	if (typeof input === 'number') return Math.floor(input / (input >= 100000000000 ? 1000 : 1));
	return /^(\d{4}-\d{2}-\d{2})(?:T.*)?$/.test(str) ? Date.parse(str) / 1000 : NaN;
};

export function convertGraph (graph: Graph, labels: Labels) {
	const index = indexGraph(graph);
	const docs = new Map<string, Document>();
	const properties = new Map<string, Property>();
	const stats = { pages: index.pages.size, journals: 0, types: index.classes.size, properties: 0, tasks: 0, links: 0,
		queries: 0, unsupportedQueries: 0, views: 0, unsupportedViews: 0, files: index.assets.size, blocks: 0, objects: 0, unresolvedReferences: 0 };
	const keyOf = (id: number) => 'ls' + uuid(graph.get(id)).replace(/-/g, '').slice(0, 24);
	const sourceId = (id: number) => 'logseq-' + (uuid(graph.get(id)) || id);
	const typeKey = (id: number) => uuid(graph.get(id)) ? keyOf(id) : 'lsclass' + id;
	const type = (id: number) => 'ot-' + typeKey(id);
	const none = (id: number) => id === undefined ? '' : sourceId(id);
	const targets = new Set([...index.pages, ...index.classes, ...index.assets]);
	const pageRefs = new Map<number, Set<number>>();
	const isDocumentBlock = (id: number) => !index.propertyValues.has(id) && !index.assets.has(id)
		&& !index.views.has(id) && !index.pages.has(id) && !index.classes.has(id);
	const classPages = new Set([...index.classes].filter(id => index.children.get(id)?.some(isDocumentBlock)));
	const classPageId = (id: number) => sourceId(id) + '-class-notes';

	const addDoc = (id: string, sbType: number, kind: string, details: Record<string, unknown>, blocks: Block[] = [],
		children = blocks.map(it => it.id), relations: { key: string; format: number }[] = [], key?: string, fields?: Record<string, unknown>) => {
		if (docs.has(id)) throw new Error('Duplicate imported object ID');
		docs.set(id, { sbType, snapshot: { data: {
			blocks: [{ id, smartblock: {}, childrenIds: children, fields }, ...blocks], details: { id, ...details },
			objectTypes: [kind], relationLinks: relations, key,
		} } });
	};

	const property = (attribute: string, key: string, name: string, format: RelationType, multiple = true) => {
		const id = 'logseq-property-' + key;
		properties.set(attribute, { id, key, name, format, multiple });
		addDoc(id, KIND.property, 'ot-relation', {
			name, layout: ObjectLayout.Relation, relationKey: key, relationFormat: format, uniqueKey: 'rel-' + key,
			...(!multiple && format === RelationType.Object ? { relationMaxCount: 1 } : {}),
		}, [], [], [], key);
	};
	property(TAGS, TAGS, labels.tags, RelationType.Object);
	property(LINKS, LINKS, labels.links, RelationType.Object);
	property(DIRECT_LINKS, DIRECT_LINKS, labels.directLinks || labels.links, RelationType.Object);
	property(IMPORTED, IMPORTED, labels.imported, RelationType.Checkbox);
	property(JOURNAL, JOURNAL, labels.journal, RelationType.Checkbox);
	property(DATE, DATE, labels.date, RelationType.Date, false);
	property(NODE_KIND, NODE_KIND, 'Logseq', RelationType.ShortText, false);
	property(':logseq.property/status', 'logseqstatus', labels.status, RelationType.Select, false);

	for (const [ id, entity ] of graph) {
		const attribute = ident(entity);
		const custom = attribute && entity.has(':logseq.property/type') && value(entity, ':logseq.property/built-in?') !== true;
		const workProperty = [':logseq.property/priority', ':logseq.property/deadline', ':logseq.property/scheduled'].includes(attribute);
		if (custom || workProperty) {
			const closed = [...graph.values()].some(it => refs(it, ':block/closed-value-property').includes(id));
			const multiple = text(entity, ':db/cardinality') === ':db.cardinality/many';
			const format = closed ? (multiple ? RelationType.MultiSelect : RelationType.Select) : propertyFormat(text(entity, ':logseq.property/type'));
			property(attribute, keyOf(id), title(entity) || attribute, format, multiple);
		}
	}
	stats.properties = properties.size;

	const customTags = (entity: Entity) => {
		const tags = new Set<number>();
		const stack = refs(entity, ':block/tags').filter(id => index.classes.has(id));
		while (stack.length) {
			const id = stack.pop();
			if (tags.has(id)) continue;
			tags.add(id);
			stack.push(...refs(graph.get(id), ':logseq.property.class/extends').filter(parent => index.classes.has(parent)));
		}
		return [...tags];
	};
	const task = (entity: Entity) => index.hasClass(entity, 'Task') || entity.has(':logseq.property/status');
	const linkedViewTargets = new Set([...index.views].flatMap(id => {
		const view = graph.get(id);
		return text(view, ':logseq.property.view/feature-type') === ':linked-references' ? refs(view, ':logseq.property/view-for') : [];
	}));
	for (const target of linkedViewTargets) {
		if (graph.get(target)?.has(':block/parent') && isDocumentBlock(target) && !index.queries.has(target)) targets.add(target);
	}
	for (const [ id, entity ] of graph) {
		if (!entity.has(':block/parent') || index.propertyValues.has(id) || index.views.has(id) || index.queries.has(id)) continue;
		if (task(entity) || customTags(entity).length || [...entity.keys()].some(key => properties.has(key))
			|| refs(entity, ':block/refs').some(ref => linkedViewTargets.has(ref))) targets.add(id);
		for (const ref of refs(entity, ':block/refs')) {
			const target = graph.get(ref);
			if (target?.has(':block/parent') && !index.propertyValues.has(ref) && !index.views.has(ref) && !index.queries.has(ref)) targets.add(ref);
		}
	}
	for (const entity of graph.values()) {
		for (const ref of refs(entity, ':block/refs')) {
			if (targets.has(ref) || index.propertyValues.has(ref) || index.views.has(ref) || index.queries.has(ref)) continue;
			const target = graph.get(ref);
			if (target?.has(':block/parent')) targets.add(ref);
		}
	}

	for (const id of index.classes) {
		const entity = graph.get(id);
		const related = new Set<string>([properties.get(TAGS).id]);
		for (const propId of refs(entity, ':logseq.property.class/properties')) {
			const p = properties.get(ident(graph.get(propId)));
			if (p) related.add(p.id);
		}
		const parents = refs(entity, ':logseq.property.class/extends').filter(parent => index.classes.has(parent)).map(sourceId);
		if (classPages.has(id)) parents.push(classPageId(id));
		addDoc(sourceId(id), KIND.type, 'ot-objectType', { name: title(entity), layout: ObjectLayout.Type,
			uniqueKey: type(id), recommendedLayout: ObjectLayout.Page, recommendedRelations: [...related], [LINKS]: parents },
			[], [], [{ key: LINKS, format: RelationType.Object }], typeKey(id));
	}
	addDoc('logseq-journal-type', KIND.type, 'ot-objectType', { name: labels.journalType, layout: ObjectLayout.Type,
		uniqueKey: 'ot-logseqjournaltype', recommendedLayout: ObjectLayout.Page, recommendedRelations: [properties.get(DATE).id] }, [], [], [], 'logseqjournaltype');

	const relationLinks = (details: Record<string, unknown>) => [...properties.values()]
		.filter(it => it.key in details).map(it => ({ key: it.key, format: it.format }));
	let optionCount = 0;
	const option = (prop: Property, item: unknown) => {
		const entity = typeof item === 'number' ? graph.get(item) : undefined;
		const name = entity ? (title(entity) || text(entity, ':logseq.property/value')) : String(item);
		const id = 'logseq-option-' + prop.key + '-' + encodeURIComponent(name);
		if (!docs.has(id)) {
			const key = (uuid(entity) ? uuid(entity).replace(/-/g, '').slice(0, 20) : 'logseq') + (++optionCount).toString(16);
			addDoc(id, KIND.option, 'ot-relationOption', { name, layout: ObjectLayout.Option, relationKey: prop.key,
				uniqueKey: 'opt-' + key }, [], [], [], key);
		}
		return id;
	};
	const propertyValue = (prop: Property, raw: unknown[]) => {
		if (prop.format === RelationType.Object) {
			return raw.flatMap(it => typeof it === 'number' && targets.has(it) ? [sourceId(it)] : []);
		}
		if (prop.format === RelationType.Select || prop.format === RelationType.MultiSelect) return raw.map(it => option(prop, it));
		const content = raw.map(item => {
			const ref = typeof item === 'number' && graph.get(item);
			return ref && index.propertyValues.has(item as number) ? value(ref, ':logseq.property/value') ?? title(ref) : item;
		});
		switch (prop.format) {
			case RelationType.Checkbox: return content[0] === true;
			case RelationType.Date: return date(content[0]);
			case RelationType.Number: return Number(content[0]);
			default: return content.map(it => String(it ?? '')).join('\n');
		}
	};
	const detailsOf = (id: number) => {
		const n = graph.get(id);
		const journal = n.has(':block/journal-day');
		const details: Record<string, unknown> = {
			name: title(n), layout: task(n) ? ObjectLayout.Task : ObjectLayout.Page,
			[IMPORTED]: true, [JOURNAL]: journal, [TAGS]: customTags(n).map(sourceId),
			[NODE_KIND]: task(n) ? 'Task' : journal ? 'Journal' : index.pages.has(id) ? 'Page' : 'Block',
		};
		const created = date(value(n, ':block/created-at'));
		const updated = date(value(n, ':block/updated-at'));
		if (Number.isFinite(created)) details.createdDate = created;
		if (Number.isFinite(updated)) details.lastModifiedDate = updated;
		if (journal) details[DATE] = date(value(n, ':block/journal-day'));
		for (const [ attr, prop ] of properties) {
			if (!n.has(attr)) continue;
			const converted = propertyValue(prop, values(n, attr));
			if (typeof converted === 'number' && !Number.isFinite(converted)) continue;
			details[prop.key] = converted;
		}
		const linked = new Set([...refs(n, ':block/refs'), ...(pageRefs.get(id) || [])]);
		details[LINKS] = [...linked].filter(target => target !== id && targets.has(target)).map(sourceId);
		details[DIRECT_LINKS] = refs(n, ':block/refs').filter(target => target !== id && targets.has(target)).map(sourceId);
		return details;
	};

	const resolve = (name: string) => index.byUuid.get(name.toLowerCase()) ?? index.byName.get(name.toLowerCase());
	const textBlock = (id: string, body: string, style = TextStyle.Paragraph, makeLinks = true): Block => {
		const marks: { type: number; param?: string; range: { from: number; to: number } }[] = [];
		let output = '';
		let from = 0;
		const pattern = /\[\[([^\]]+)\]\]|\(\(([\da-f-]{36})\)\)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(?<!\*)\*\*([^*\n]+)\*\*|`([^`\n]+)`/gi;
		if (makeLinks) for (const match of body.matchAll(pattern)) {
			output += body.slice(from, match.index);
			const markStart = output.length;
			const reference = match[1] || match[2];
			if (reference) {
				const target = resolve(reference);
				if (target !== undefined && targets.has(target)) {
					output += title(graph.get(target)) || reference;
					marks.push({ type: MarkType.Mention, param: none(target), range: { from: markStart, to: output.length } });
					stats.links++;
				} else {
					output += match[0];
					stats.unresolvedReferences++;
				}
			} else {
				output += match[3] || match[5] || match[6];
				marks.push({ type: match[4] ? MarkType.Link : match[5] ? MarkType.Bold : MarkType.Code,
					param: match[4], range: { from: markStart, to: output.length } });
			}
			from = match.index + match[0].length;
		}
		output += body.slice(from);
		return { id, text: { text: output, style, marks: { marks } } };
	};

	const viewSettings = (id: string, name: string, filters: QueryFilter[], viewType = 0, sorts: unknown[] = []) => {
		const viewId = id + '-view';
		return { views: [{ id: viewId, name, type: viewType, filters, sorts,
			relations: [{ key: 'name', isVisible: true, width: 320 }] }], activeView: viewId };
	};
	const queryPage = (id: string, name: string, filters: QueryFilter[], viewType = 0, sorts: unknown[] = []) => {
		const block = { id: id + '-query', dataview: viewSettings(id, name, filters, viewType, sorts) };
		addDoc(id, KIND.page, 'ot-set', { name, layout: ObjectLayout.Set, setOf: [properties.get(IMPORTED).id] }, [block]);
	};
	const convertedQueries = new Map<number, { target: string; filters: QueryFilter[]; name: string }>();
	const queryFallbacks = new Map<number, string>();
	for (const id of index.queries) {
		const entity = graph.get(id);
		const raw = value(entity, ':logseq.property/query');
		const source = typeof raw === 'number' ? title(graph.get(raw)) : String(raw ?? title(entity));
		const filter = simpleQuery(source, name => {
			const tag = resolve(name);
			return index.classes.has(tag) ? sourceId(tag) : '';
		}, TAGS);
		const filters = filter && importableFilters(filter);
		if (filters) {
			const target = sourceId(id) + '-query';
			const name = title(entity) || labels.queries;
			queryPage(target, name, filters);
			convertedQueries.set(id, { target, filters, name });
			stats.queries++;
		} else {
			queryFallbacks.set(id, source);
			stats.unsupportedQueries++;
		}
	}
	const viewBlocks: Block[] = [];
	const rule = (key: string, format: number, condition: number, value: unknown): QueryFilter => ({
		id: `${key}-${condition}`, RelationKey: key, format, condition, value,
	});
	const viewProperty = (attr: string) => {
		if (attr === ':block/created-at') return { key: 'createdDate', format: RelationType.Date };
		if (attr === ':block/updated-at') return { key: 'lastModifiedDate', format: RelationType.Date };
		return properties.get(attr);
	};
	const aliases = new Map<number, Set<number>>();
	for (const id of index.pages) {
		for (const alias of refs(graph.get(id), ':block/alias').filter(it => it !== id && index.pages.has(it))) {
			if (!aliases.has(id)) aliases.set(id, new Set());
			if (!aliases.has(alias)) aliases.set(alias, new Set());
			aliases.get(id).add(alias);
			aliases.get(alias).add(id);
		}
	}
	for (const id of index.views) {
		const n = graph.get(id);
		const features = text(n, ':logseq.property.view/feature-type');
		const target = refs(n, ':logseq.property/view-for')[0];
		const viewType = ident(graph.get(refs(n, ':logseq.property.view/type')[0])).split('.').pop();
		const display = { table: 0, list: 1, gallery: 2, board: 3, calendar: 4 }[viewType || 'table'];
		const query = sourceId(id) + '-view-object';
		let name = title(n) || `${title(graph.get(target)) || labels.queries} · ${features.slice(1)}`;
		if (features === ':unlinked-references' && index.pages.has(target)) {
			name += ` · ${title(graph.get(target))}`;
			const pages = new Set([target]);
			for (const page of pages) for (const alias of aliases.get(page) || []) pages.add(alias);
			const links = [...pages].map((page, position) => ({
				id: query + '-target-' + position,
				fields: position ? { logseqUnlinkedAlias: true } : { logseqUnlinkedReferences: [...pages].map(sourceId) },
				link: { targetBlockId: sourceId(page) },
			}));
			addDoc(query, KIND.page, 'ot-page', { name, layout: ObjectLayout.Page }, links);
			viewBlocks.push({ id: query + '-link', link: { targetBlockId: query } });
			stats.views++;
			continue;
		}
		const filters: QueryFilter[] = [];
		let supported = display !== undefined;
		if (features === ':class-objects' && index.classes.has(target)) {
			filters.push(rule(TAGS, RelationType.Object, 9, [sourceId(target)]));
		} else if (features === ':class-objects' && /^:logseq\.class\/(Task|Page|Journal)$/.test(ident(graph.get(target)))) {
			filters.push(rule(NODE_KIND, RelationType.ShortText, 1, ident(graph.get(target)).split('/')[1]));
		} else if (features === ':all-pages') {
			filters.push(rule(NODE_KIND, RelationType.ShortText, 2, 'Task'), rule(NODE_KIND, RelationType.ShortText, 2, 'Block'));
		} else if (features === ':linked-references' && targets.has(target)) {
			filters.push(rule(DIRECT_LINKS, RelationType.Object, 9, [sourceId(target)]));
		} else {
			supported = false;
		}
		const saved = value(n, ':logseq.property.table/filters') as any;
		const rows = saved?.get?.(transit.keyword('filters')) || [];
		const conditions = { ':after': FilterCondition.GreaterOrEqual, ':before': FilterCondition.LessOrEqual, ':=': 1, ':not=': 2 };
		const extra: QueryFilter[] = [];
		for (const row of rows) {
			const prop = viewProperty(String(row?.[0]));
			const condition = conditions[String(row?.[1])];
			const relative = prop?.format === RelationType.Date && relativeDateFilter(row[2], condition);
			if (relative) {
				extra.push({ ...rule(prop.key, prop.format, condition, relative.value), ...relative });
				continue;
			}
			const input = prop?.format === RelationType.Date ? date(row[2]) : row[2];
			if (!prop || !condition || !['number', 'boolean', 'string'].includes(typeof input) || (typeof input === 'number' && !Number.isFinite(input))) {
				supported = false;
				continue;
			}
			extra.push({ ...rule(prop.key, prop.format, condition, input), includeTime: prop.format === RelationType.Date });
		}
		if (extra.length > 1 && saved.get(transit.keyword('or?'))) supported = false;
		else filters.push(...extra);
		const savedSort = value(n, ':logseq.property.table/sorting');
		const sorts = (Array.isArray(savedSort) ? savedSort : []).flatMap((sort, position) => {
			const prop = viewProperty(String(sort.get?.(transit.keyword('id'))));
			if (!prop) { supported = false; return []; }
			return [{ id: 'logseq-sort-' + position, RelationKey: prop.key, type: sort.get?.(transit.keyword('asc?')) ? 0 : 1, format: prop.format }];
		});
		if (supported) {
			queryPage(query, name, filters, display, sorts);
			viewBlocks.push({ id: query + '-link', link: { targetBlockId: query } });
			stats.views++;
		} else {
			const config = transit.writer('json').write(transit.map([...n].flatMap(([attr, entries]) => [transit.keyword(attr.slice(1)), entries])));
			viewBlocks.push(textBlock(query + '-source', `${name}\n${labels.unresolvedQuery}\n${config}`, TextStyle.Code, false));
			stats.unsupportedViews++;
		}
	}
	if (viewBlocks.length) addDoc('logseq-views', KIND.page, 'ot-page', { name: labels.queries, layout: ObjectLayout.Page }, viewBlocks);

	const appendChildren = (parent: number, blocks: Block[], active: Set<number>): string[] => {
		const ids: string[] = [];
		for (const id of index.children.get(parent) || []) {
			if (!isDocumentBlock(id)) continue;
			if (active.has(id)) throw new Error('Cycle in Logseq block hierarchy');
			active.add(id);
			const n = graph.get(id);
			const blockId = sourceId(id) + '-block';
			const source = title(n);
			const query = convertedQueries.get(id);
			const rawQuery = queryFallbacks.get(id);
			const heading = Number(value(n, ':logseq.property/heading'));
			const order = text(n, ':logseq.property/order-list-type');
			const style = heading >= 1 && heading <= 4 ? heading : order.endsWith('/number') ? TextStyle.Numbered : TextStyle.Bulleted;
			let block: Block;
			if (query) block = { id: blockId, dataview: { ...viewSettings(blockId, query.name, query.filters), TargetObjectId: query.target } };
			else if (rawQuery !== undefined) block = textBlock(blockId, labels.unresolvedQuery + '\n' + rawQuery, TextStyle.Code, false);
			else if (targets.has(id)) block = { id: blockId, link: { targetBlockId: sourceId(id) } };
			else block = textBlock(blockId, source, style);
			blocks.push(block);
			ids.push(blockId);
			if (!targets.has(id)) block.childrenIds = appendChildren(id, blocks, active);
			active.delete(id);
		}
		return ids;
	};
	for (const [ id, entity ] of graph) {
		const page = refs(entity, ':block/page')[0];
		if (page !== undefined) {
			const set = pageRefs.get(page) || new Set<number>();
			for (const reference of refs(entity, ':block/refs')) set.add(reference);
			pageRefs.set(page, set);
		}
		if (isDocumentBlock(id) && entity.has(':block/parent')) stats.blocks++;
	}
	for (const id of targets) {
		if (index.classes.has(id)) continue;
		const entity = graph.get(id);
		const objectId = sourceId(id);
		const details = detailsOf(id);
		const isTask = task(entity);
		const journal = entity.has(':block/journal-day');
		if (journal) stats.journals++;
		if (isTask) stats.tasks++;
		const tag = customTags(entity)[0];
		const kind = isTask ? 'ot-task' : journal ? 'ot-logseqjournaltype' : tag !== undefined ? type(tag) : 'ot-page';
		const original = title(entity);
		const body = entity.has(':block/parent') && !index.assets.has(id) ? textBlock(objectId + '-text', original) : null;
		const displayName = body ? String((body.text as { text: string }).text) : original;
		details.name = displayName;
		const content = textBlock(objectId + '-title', displayName, TextStyle.Title, false);
		const blocks = [content];
		const children = [content.id];
		if (index.assets.has(id)) {
			const missing = textBlock(objectId + '-missing', labels.missingFile);
			blocks.push(missing);
			children.push(missing.id);
		} else {
			if (body && (displayName !== original || original.includes('\n'))) {
				body.fields = { logseqSourceText: true };
				blocks.push(body);
				children.push(body.id);
			}
			children.push(...appendChildren(id, blocks, new Set([id])));
		}
		const page = refs(entity, ':block/page')[0];
		const fields = page !== undefined ? { logseqSourcePage: sourceId(page) } : undefined;
		addDoc(objectId, KIND.page, kind, details, blocks, children, relationLinks(details), undefined, fields);
	}
	for (const id of classPages) {
		const objectId = classPageId(id);
		const name = title(graph.get(id)) + ' · Logseq';
		const heading = textBlock(objectId + '-title', name, TextStyle.Title, false);
		const blocks = [heading];
		const children = [heading.id, ...appendChildren(id, blocks, new Set([id]))];
		const details = { name, layout: ObjectLayout.Page, [LINKS]: [sourceId(id)], [TAGS]: [sourceId(id)] };
		addDoc(objectId, KIND.page, 'ot-page', details, blocks, children, relationLinks(details));
	}
	stats.objects = docs.size;
	// Older imports kept some linked-reference targets as ordinary editor blocks.
	const viewTargetAncestors = new Map<string, string[]>();
	for (const target of linkedViewTargets) {
		const ancestors = new Set<number>();
		let parent = refs(graph.get(target), ':block/parent')[0];
		while (parent !== undefined && !ancestors.has(parent)) {
			ancestors.add(parent);
			parent = refs(graph.get(parent), ':block/parent')[0];
		}
		viewTargetAncestors.set(sourceId(target), [...ancestors].flatMap(id => classPages.has(id) ? [classPageId(id)] : [sourceId(id)]));
	}
	const template = index.byIdent.get(':logseq.class/Template');
	return { docs, stats, viewTargetAncestors, templateSourceId: none(template) };
}
