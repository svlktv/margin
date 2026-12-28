import type { Entity, Graph } from './database';

export const values = (entity: Entity, key: string) => entity?.get(key) || [];
export const value = (entity: Entity, key: string) => values(entity, key)[0];
export const refs = (entity: Entity, key: string) => values(entity, key).filter((it): it is number => typeof it === 'number');
export const text = (entity: Entity, key: string) => String(value(entity, key) ?? '');
export const ident = (entity: Entity) => text(entity, ':db/ident');
export const title = (entity: Entity) => text(entity, ':block/title') || text(entity, ':block/name');
export const uuid = (entity: Entity) => text(entity, ':block/uuid');

const classPrefix = ':logseq.class/';

export function indexGraph (graph: Graph) {
	const byUuid = new Map<string, number>();
	const byName = new Map<string, number>();
	const byIdent = new Map<string, number>();
	const children = new Map<number, number[]>();
	const classes = new Set<number>();
	const pages = new Set<number>();
	const assets = new Set<number>();
	const queries = new Set<number>();
	const views = new Set<number>();
	const propertyValues = new Set<number>();
	const hasClass = (entity: Entity, name: string) => refs(entity, ':block/tags').some(id => ident(graph.get(id)) === classPrefix + name);

	for (const [ id, entity ] of graph) {
		const key = ident(entity);
		if (key) byIdent.set(key, id);
		const blockUuid = uuid(entity);
		if (blockUuid) byUuid.set(blockUuid.toLowerCase(), id);
		if (key.startsWith(':user.class/') || key === ':logseq.class/Template' || (!key && hasClass(entity, 'Tag'))) classes.add(id);
		if (!key && entity.has(':block/name') && (hasClass(entity, 'Page') || hasClass(entity, 'Journal') || !values(entity, ':block/tags').length)) pages.add(id);
		if (hasClass(entity, 'Asset')) assets.add(id);
		if (entity.has(':logseq.property/query') || hasClass(entity, 'Query')) queries.add(id);
		if (entity.has(':logseq.property/view-for')) views.add(id);
		if (entity.has(':logseq.property/created-from-property')) propertyValues.add(id);
		const parent = refs(entity, ':block/parent')[0];
		if (parent !== undefined) {
			const siblings = children.get(parent) || [];
			siblings.push(id);
			children.set(parent, siblings);
		}
	}
	for (const id of [...pages, ...classes]) {
		const entity = graph.get(id);
		const names = [title(entity), text(entity, ':block/name')];
		for (const name of names) if (name) byName.set(name.toLowerCase(), id);
	}
	for (const siblings of children.values()) {
		siblings.sort((left, right) => {
			const a = text(graph.get(left), ':block/order');
			const b = text(graph.get(right), ':block/order');
			return a < b ? -1 : a > b ? 1 : left - right;
		});
	}

	return { byUuid, byName, byIdent, children, classes, pages, assets, queries, views, propertyValues, hasClass };
}
