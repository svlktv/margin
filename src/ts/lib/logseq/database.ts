import type { Database } from 'sql.js';
import transit from 'transit-js';

export type Entity = Map<string, unknown[]>;
export type Graph = Map<number, Entity>;

const keyword = transit.keyword;
const read = (content: string) => transit.reader('json').read(content);

export function readGraph (database: Database): Graph {
	const row = database.prepare('SELECT content, addresses FROM kvs WHERE addr = ?');
	try {
		const at = (addr: number) => {
			if (!Number.isSafeInteger(addr) || !row.bind([addr]) || !row.step()) throw new Error('Invalid Logseq index');
			const [ content, children ] = row.get();
			row.reset();
			if (typeof content !== 'string') throw new Error('Invalid Logseq storage');
			return { content, children };
		};
		const root = read(at(0).content);
		const graph: Graph = new Map();
		const seen = new Set<number>();
		const stack = [root?.get?.(keyword('eavt'))];
		while (stack.length) {
			const addr = stack.pop();
			if (seen.has(addr)) throw new Error('Duplicate Logseq index page');
			seen.add(addr);
			const { content, children } = at(addr);
			if (children !== null) {
				if (typeof children !== 'string') throw new Error('Invalid Logseq index children');
				const addresses = JSON.parse(children);
				if (!Array.isArray(addresses) || addresses.some(it => !Number.isSafeInteger(it))) throw new Error('Invalid Logseq index children');
				for (let i = addresses.length - 1; i >= 0; i--) stack.push(addresses[i]);
				continue;
			}
			const datoms = read(content)?.get?.(keyword('keys'));
			if (!Array.isArray(datoms)) throw new Error('Invalid Logseq index leaf');
			for (const datom of datoms) {
				if (!Array.isArray(datom) || !Number.isSafeInteger(datom[0]) || !transit.isKeyword(datom[1])) throw new Error('Invalid Logseq datom');
				const [ id, key, value ] = datom;
				const attr = String(key);
				const entity = graph.get(id) || new Map<string, unknown[]>();
				const values = entity.get(attr) || [];
				values.push(value);
				entity.set(attr, values);
				graph.set(id, entity);
			}
		}
		return graph;
	} finally {
		row.free();
	}
}

export async function openGraph (buffer: ArrayBuffer) {
	const { default: initSql } = await import('sql.js/dist/sql-wasm-inline.js');
	const { Database } = await initSql();
	const database = new Database(new Uint8Array(buffer));
	try {
		return readGraph(database);
	} finally {
		database.close();
	}
}
