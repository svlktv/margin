import { expect, it } from 'vitest';
import { convertGraph } from './convert';
import type { Entity, Graph } from './database';

const entity = (details: Record<string, unknown>, id: number): Entity => new Map([
	...Object.entries(details).map(([key, value]): [string, unknown[]] => [key, Array.isArray(value) ? value : [value]]),
	[ ':block/uuid', [`7d98f99a-09dc-4bc8-92e3-${id.toString().padStart(12, '0')}`] ],
]);

const labels = {
	tags: 'Tags', links: 'Links', imported: 'Logseq', journal: 'Journal', date: 'Journal date', journalType: 'Journal',
	missingFile: 'Missing file', queries: 'Logseq views', unresolvedQuery: 'Original query', status: 'Status',
};

it('keeps queries inside tag notes and gives each task status its own native option', () => {
	const graph: Graph = new Map([
		[1, entity({ ':db/ident': ':logseq.class/Tag' }, 1)],
		[2, entity({ ':db/ident': ':logseq.class/Query' }, 2)],
		[3, entity({ ':db/ident': ':logseq.class/Task' }, 3)],
		[4, entity({ ':db/ident': ':logseq.class/Page' }, 4)],
		[5, entity({ ':db/ident': ':user.class/project', ':block/name':'project', ':block/title':'Project', ':block/tags':1 }, 5)],
		[6, entity({ ':block/parent':5, ':block/page':5, ':block/tags':2, ':logseq.property/query':7 }, 6)],
		[7, entity({ ':block/parent':6, ':block/page':5, ':block/title':'#Project', ':logseq.property/created-from-property':20 }, 7)],
		[8, entity({ ':block/parent':12, ':block/page':12, ':block/tags':[3,5], ':block/title':'First task', ':logseq.property/status':10 }, 8)],
		[9, entity({ ':block/parent':12, ':block/page':12, ':block/tags':[3,5], ':block/title':'Second task', ':logseq.property/status':11 }, 9)],
		[10, entity({ ':block/title':'Todo' }, 10)],
		[11, entity({ ':block/title':'Done' }, 11)],
		[12, entity({ ':block/name':'tasks', ':block/title':'Tasks', ':block/tags':4 }, 12)],
	]);
	const { docs, stats } = convertGraph(graph, labels);
	const options = [...docs.values()].filter(item => item.sbType === 529);
	expect(options).toHaveLength(2);
	expect(new Set(options.map(item => item.snapshot.data.key)).size).toBe(2);
	expect(stats).toMatchObject({ pages: 1, types: 1, tasks: 2, queries: 1, unsupportedQueries: 0 });
	const companion = [...docs].find(([id]) => id.endsWith('-class-notes'))?.[1];
	const blocks = companion.snapshot.data.blocks as { dataview?: { TargetObjectId: string } }[];
	const target = blocks.find(block => block.dataview)?.dataview.TargetObjectId;
	expect(target).toBeTruthy();
	expect(docs.has(target)).toBe(true);
});
