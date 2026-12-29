import { BlockType } from '../../interface/block';
import { MarkType, TextStyle } from '../../interface/block/text';

type MentionBlock = {
	id: string;
	type: BlockType;
	fields?: { logseqSourceText?: boolean; logseqSourcePage?: string };
	content: { text?: string; style?: TextStyle; marks?: { type: MarkType; param?: string; range: { from: number; to: number } }[] };
};

export function unlinkedMentions (blocks: MentionBlock[], names: string[], targets: Set<string>, sourcePages: Set<string>, sourceId?: string) {
	if (blocks.some(block => block.fields?.logseqSourcePage && sourcePages.has(block.fields.logseqSourcePage))) return [];
	const importedTextId = sourceId?.startsWith('logseq-') ? sourceId + '-text' : '';
	const skipTitle = sourceId?.endsWith('-class-notes')
		|| blocks.some(block => block.fields?.logseqSourceText || block.id === importedTextId);
	const title = blocks.find(block => block.id === 'title' && block.content.style === TextStyle.Title)
		|| blocks.find(block => block.content.style === TextStyle.Title);
	return blocks.flatMap(block => {
		if (block.type !== BlockType.Text || (block.content.style === TextStyle.Title && (skipTitle || block !== title))) return [];
		const { text, marks = [] } = block.content;
		if (!text) return [];
		const references = marks.filter(mark => [MarkType.Mention, MarkType.Object].includes(mark.type));
		if (references.some(mark => targets.has(mark.param))) return [];
		let from = 0;
		const segments = references.sort((a, b) => a.range.from - b.range.from).map(mark => {
			const segment = text.slice(from, Math.max(from, mark.range.from));
			from = Math.max(from, mark.range.to);
			return segment;
		});
		segments.push(text.slice(from));
		const matches = segments.some(segment => names.some(name => segment.toLowerCase().includes(name)));
		return matches ? [{ id: block.id, text }] : [];
	});
}
