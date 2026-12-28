import { describe, expect, it } from 'vitest';
import { importableFilters, relativeDateFilter, simpleQuery } from './query';
import { FilterCondition, FilterQuickOption } from '../../interface/block/dataview';

const resolve = (name: string) => ({ Project: 'project', 'On hold': 'hold', Review: 'review' })[name] || '';
const query = (source: string) => simpleQuery(source, resolve, 'tags');

describe('Logseq simple queries', () => {
	it('keeps the Boolean conditions of a tag query and translates its object references', () => {
		const filters = importableFilters(query('(and #Project (not #[[On hold]]))'));
		expect(filters.map(({ condition, value }) => ({ condition, value }))).toEqual([
			{ condition: 9, value: ['project'] },
			{ condition: 10, value: ['hold'] },
		]);
	});

	it('merges a disjunction on the same property into one native membership filter', () => {
		const [ filter ] = importableFilters(query('(or #Project #Review)'));
		expect(filter.value).toEqual(['project', 'review']);
	});

	it('keeps queries that cannot be represented for manual conversion instead of changing their meaning', () => {
		expect(importableFilters(query('(or (and #Project #Review) #[[On hold]])'))).toBeNull();
		expect(query('(and #Project #Unknown)')).toBeNull();
		expect(query('[:find ?b :where [?b :block/uuid ?id]]')).toBeNull();
	});
});

it('keeps seven days ago relative to when the view is opened', () => {
	expect(relativeDateFilter('1 week ago', FilterCondition.GreaterOrEqual)).toEqual({
		value: 7, quickOption: FilterQuickOption.NumberOfDaysAgo, includeTime: true,
	});
	expect(relativeDateFilter('1 week ago', FilterCondition.Equal)).toBeNull();
});
