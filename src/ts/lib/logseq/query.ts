import { FilterCondition, FilterQuickOption } from '../../interface/block/dataview';

export interface QueryFilter {
	id: string;
	RelationKey?: string;
	format?: number;
	condition?: number;
	value?: unknown;
	quickOption?: FilterQuickOption;
	includeTime?: boolean;
	operator?: number;
	nestedFilters?: QueryFilter[];
}

export function relativeDateFilter (input: unknown, condition: FilterCondition) {
	const days = { '1 day ago': 1, '3 days ago': 3, '1 week ago': 7 }[String(input)];
	if (!days || ![FilterCondition.GreaterOrEqual, FilterCondition.LessOrEqual].includes(condition)) return null;
	return { value: days, quickOption: FilterQuickOption.NumberOfDaysAgo, includeTime: true };
}

export function importableFilters (filter: QueryFilter): QueryFilter[] | null {
	if (!filter.nestedFilters) return [filter];
	const groups = filter.nestedFilters.map(importableFilters);
	if (groups.some(group => !group)) return null;
	const children = groups.flat();
	if (filter.operator === 2) return children;
	if (groups.some(group => group.length !== 1)) return null;
	const first = children[0];
	if (children.every(it => it.RelationKey === first.RelationKey && it.condition === 9 && Array.isArray(it.value))) {
		return [{ ...first, value: children.flatMap(it => it.value as string[]) }];
	}
	return null;
}

type Term = string | Term[];

// Simple Logseq queries are data. Never run Datalog or code from a backup.
export function simpleQuery (source: string, resolve: (name: string) => string, relation: string): QueryFilter | null {
	const tokens = source.match(/#?\[\[[^\]]+\]\]|"(?:\\.|[^"\\])*"|[()]|[^\s()]+/g) || [];
	let cursor = 0;
	const parse = (depth: number): Term => {
		const token = tokens[cursor++];
		if (token !== '(') {
			if (!token || token === ')') throw new Error('Invalid query');
			return token;
		}
		if (depth > 64) throw new Error('Invalid query');
		const terms: Term[] = [];
		while (cursor < tokens.length && tokens[cursor] !== ')') terms.push(parse(depth + 1));
		if (tokens[cursor++] !== ')') throw new Error('Invalid query');
		return terms;
	};
	let filters = 0;
	const convert = (term: Term, inverse = false): QueryFilter => {
		const id = 'logseq-filter-' + (++filters);
		if (typeof term === 'string') {
			const match = /^(?:#?\[\[([^\]]+)\]\]|#([^\s]+))$/.exec(term);
			const target = match && resolve(match[1] || match[2]);
			if (!target) throw new Error('Unmapped query term');
			return { id, RelationKey: relation, format: 100, condition: inverse ? 10 : 9, value: [target] };
		}
		const [ op, ...operands ] = term;
		if (op === 'not' && operands.length === 1) return convert(operands[0], !inverse);
		if ((op !== 'and' && op !== 'or') || !operands.length) throw new Error('Unsupported query operator');
		return { id, operator: (op === 'or') !== inverse ? 1 : 2, nestedFilters: operands.map(it => convert(it, inverse)) };
	};
	try {
		const term = parse(0);
		return cursor === tokens.length ? convert(term) : null;
	} catch {
		return null;
	}
}
