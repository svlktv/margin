import * as I from 'Interface';
import { publisherKeyValid } from './publisherProtocol';
import { buildCreatedForest } from './util/createdTree';
import { hasReportAccess } from './reportSpace';

export type SiteScope = { kind: 'branch' | 'project'; spaceId: string; rootId?: string };
export type SiteEntry = { id: string; title: string; depth: number; isCollection: boolean };
export type SitePlan = {
	scope: SiteScope;
	title: string;
	entries: SiteEntry[];
	children: Map<string, string[]>;
};

type SiteObject = {
	id: string;
	name?: string;
	spaceId?: string;
	resolvedLayout: I.ObjectLayout;
	createdInContext?: string;
	links?: string[];
	source?: string;
	isHidden?: boolean;
	isHiddenDiscovery?: boolean;
};

const objectKeys = [ 'id', 'name', 'spaceId', 'resolvedLayout', 'createdInContext', 'links', 'source', 'isHidden', 'isHiddenDiscovery' ];
const documentLayouts = [ I.ObjectLayout.Page, I.ObjectLayout.Note, I.ObjectLayout.Task, I.ObjectLayout.Human, I.ObjectLayout.Collection ];

const getObjects = (spaceId: string, extraFilters: I.Filter[] = [], limit = 0) => new Promise<SiteObject[]>((resolve, reject) => {
	const filters = U.Subscription.getBaseFilters({ ignoreHidden: true, ignoreDeleted: true, ignoreArchived: true,
		filters: U.Subscription.createdTreeFilters(false).concat([
			{ relationKey: 'resolvedLayout', condition: I.FilterCondition.In, value: documentLayouts },
		]).concat(extraFilters),
	});
	const sorts = [ { relationKey: 'name', type: I.SortType.Asc } ];
	C.ObjectSearch(spaceId, filters, sorts, objectKeys, '', 0, limit, message => {
		if (message.error.code) reject(new Error('Could not read the channel'));
		else resolve(message.records || []);
	});
});

const getCollectionMembers = (spaceId: string, collectionId: string) => new Promise<string[]>((resolve, reject) => {
	const subId = `margin-site-${crypto.randomUUID()}`;
	U.Subscription.subscribe({ spaceId, subId, collectionId, keys: [ 'id' ], noDeps: true }, message => {
		U.Subscription.destroyList([ subId ], true);
		if (message.error.code) reject(new Error('Could not read the collection'));
		else resolve((message.records || []).map((object: { id: string }) => object.id));
	});
});

export const canShareProject = (spaceId: string) => {
	const space = U.Space.getSpaceviewBySpaceId(spaceId);
	return Boolean(space?.isLocalOk && !space.isPersonal && !space.isOneToOne && !hasReportAccess(spaceId));
};

export const hasShareableSection = async (spaceId: string, rootId: string) => {
	if (hasReportAccess(spaceId)) return false;
	const root = S.Detail.get(rootId, rootId, [ 'resolvedLayout', 'links' ]);
	if (root.resolvedLayout === I.ObjectLayout.Collection) return true;
	const links = Relation.getArrayValue(root.links);
	if (!links.length) return false;
	const records = await getObjects(spaceId, [
		{ relationKey: 'id', condition: I.FilterCondition.In, value: links },
		{ relationKey: 'createdInContext', condition: I.FilterCondition.Equal, value: rootId },
	], 1);
	return records.length > 0;
};

export const resolveSitePlan = async (scope: SiteScope, signal: AbortSignal): Promise<SitePlan> => {
	if (scope.kind === 'project' && !canShareProject(scope.spaceId)) throw new Error('Channel is unavailable for project sharing');
	const records = (await getObjects(scope.spaceId)).filter(record => publisherKeyValid(record.id) &&
		(!record.spaceId || record.spaceId === scope.spaceId) && !record.isHidden && !record.isHiddenDiscovery &&
		!record.source?.startsWith('urn:margin:daily-report:'));
	signal.throwIfAborted();
	const objects = new Map(records.map(record => [ record.id, record ]));
	const forest = buildCreatedForest(records.map(record => ({
		id: record.id,
		contextId: Relation.getStringValue(record.createdInContext),
		links: Relation.getArrayValue(record.links),
		canParent: true,
	})));
	const nestedIds = new Set([...forest.childrenOf.values()].flat());
	const children = new Map<string, string[]>();
	const visited = new Set<string>();
	const entries: SiteEntry[] = [];
	const start = scope.kind === 'branch' ? [ scope.rootId ] : records.filter(record => !nestedIds.has(record.id)).map(record => record.id);
	const queue = start.map(id => ({ id, depth: 0 })).reverse();
	while (queue.length) {
		signal.throwIfAborted();
		const { id, depth } = queue.pop();
		const record = objects.get(id);
		if (!record || visited.has(id)) continue;
		visited.add(id);
		const isCollection = Number(record.resolvedLayout) === I.ObjectLayout.Collection;
		entries.push({ id, title: record.name || translate('defaultNamePage'), depth, isCollection });
		const nested = forest.childrenOf.get(id) || [];
		const members = isCollection ? await getCollectionMembers(scope.spaceId, id) : [];
		const contents = [...new Set(nested.concat(members))].filter(child => child !== id && objects.has(child));
		if (contents.length) children.set(id, contents);
		const next = scope.kind === 'branch' ? contents : nested;
		queue.push(...next.map(child => ({ id: child, depth: depth + 1 })).reverse());
	};
	signal.throwIfAborted();
	if (scope.kind === 'branch' && !entries.length) throw new Error('Section is unavailable');
	const title = scope.kind === 'branch' ? entries[0].title : U.Space.getSpaceviewBySpaceId(scope.spaceId)?.name || translate('marginProjectSite');
	return { scope, title, entries, children };
};
