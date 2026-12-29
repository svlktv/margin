import { expect, it } from 'vitest';
import { BlockType } from '../../interface/block';
import { MarkType, TextStyle } from '../../interface/block/text';
import { unlinkedMentions } from './mentions';

it('matches only plain mentions outside the source page, including aliases', () => {
	const paragraph = (id: string, text: string) => ({ id, type: BlockType.Text, content: { text } });
	const mark = (param: string, from: number, to: number) => ({ type: MarkType.Mention, param, range: { from, to } });
	const matching = paragraph('match', 'Ask the help desk about the build.');
	const linked = { ...matching, id: 'target-link', content: { ...matching.content, marks: [mark('target', 8, 17)] } };
	const unrelatedMark = { ...matching, id: 'other-link', content: { ...matching.content, marks: [mark('other', 8, 17)] } };
	const alias = paragraph('alias', 'Ask SUPPORT.');
	const names = ['help desk', 'support'];
	const targets = new Set(['target', 'alias-target']);
	const sourcePages = new Set(['source']);
	expect(unlinkedMentions([matching, linked, unrelatedMark, alias], names, targets, sourcePages)).toEqual([
		{ id: 'match', text: matching.content.text }, { id: 'alias', text: alias.content.text },
	]);
	expect(unlinkedMentions([{ ...matching, fields: { logseqSourcePage: 'source' } }], names, targets, sourcePages)).toEqual([]);
});

it('counts the live title once when an imported source also contains a title block', () => {
	const oldTitle = { id: 'logseq-old-title', type: BlockType.Text, content: { style: TextStyle.Title, text: 'Old support note' } };
	const title = { ...oldTitle, id: 'title', content: { ...oldTitle.content, text: 'New support note' } };
	expect(unlinkedMentions([oldTitle, title], ['support'], new Set(), new Set())).toEqual([{ id: 'title', text: 'New support note' }]);
});

it('uses the marked text rather than its generated title for a 0.3.4 import', () => {
	const title = { id: 'title', type: BlockType.Text, content: { style: TextStyle.Title, text: 'Support' } };
	const source = { id: 'logseq-item-text', type: BlockType.Text, content: {
		text: 'Support', marks: [{ type: MarkType.Mention, param: 'target', range: { from: 0, to: 7 } }],
	} };
	expect(unlinkedMentions([title, source], ['support'], new Set(['target']), new Set(), 'logseq-item')).toEqual([]);
});
