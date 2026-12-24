import React, { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { Block } from 'Component';
import * as I from 'Interface';
import * as M from 'Model';
import { focus } from 'Lib/focus';
import { getObjectLink, hostedDocumentLink } from 'Lib/objectLink';
import type { DeskDocument, DeskPart } from 'Lib/serviceDeskProtocol';
import { chooseDeskDocument, DeskDocumentLink } from './documents';

type Props = {
	parts: DeskPart[];
	documents?: DeskDocument[];
	placeholder?: string;
	disabled?: boolean;
	onChange?: (parts: DeskPart[], text: string) => void;
	onSubmit?: () => void;
};

const placeholder = '\uFFFC';
const target = (doc: DeskDocument) => doc.spaceId + '/' + doc.id;
const asDocument = (value: string): DeskDocument => {
	const [ spaceId, id ] = String(value).split('/');
	return { spaceId, id };
};

// Drafts keep stable targets as blocks move. The wire format uses indices into
// the document list, with a single replacement character in the text.
export const messageContent = (parts: DeskPart[]) => {
	const documents: DeskDocument[] = [];
	const content = parts.map(part => ({
		...part,
		marks: part.marks.map(mark => {
			if (mark.type !== I.MarkType.Mention) return mark;
			let index = documents.findIndex(doc => target(doc) === mark.param);
			if (index < 0) index = documents.push(asDocument(mark.param)) - 1;
			return { ...mark, param: String(index) };
		}),
	}));
	return { parts: content, documents };
};

const textBlock = (part?: DeskPart, documents?: DeskDocument[]) => new M.Block({
	id: 'desk-' + Math.random().toString(36).slice(2),
	type: I.BlockType.Text,
	childrenIds: [],
	fields: { lang: part?.lang || '' },
	content: {
		style: part?.style ?? I.TextStyle.Paragraph,
		text: part?.text || '',
		checked: !!part?.checked,
		marks: (part?.marks || []).map(mark => {
			if (!documents || (mark.type !== I.MarkType.Mention)) return mark;
			const doc = documents[Number(mark.param)];
			return { ...mark, param: doc ? target(doc) : '' };
		}),
	},
});

const sections = () => [
	{ id: 'link', name: translate('menuBlockAddSectionLink'), children: [
		{ ...U.Menu.getBlockLink()[0], arrow: false, name: translate('marginDeskAttach') },
	] },
	{ id: 'text', name: translate('menuBlockAddSectionText'), children: U.Menu.getBlockText().filter(item => !item.isDiv && (item.id !== I.TextStyle.Callout)) },
	{ id: 'list', name: translate('menuBlockAddSectionList'), children: U.Menu.getBlockList().filter(item => item.id <= I.TextStyle.Numbered) },
	{ id: 'media', name: translate('menuBlockAddSectionMedia'), children: U.Menu.getBlockMedia().filter(item => item.type === I.BlockType.Text) },
];

export type DeskBlockRef = { attach: () => void; focus: () => void };

// Use the page editor's Block components and block store. The draft belongs to
// the ticket session, so writes never create a page in the active Heart space.
export const DeskBlocks = forwardRef<DeskBlockRef, Props>((props, ref) => {
	const { parts, documents, onChange, onSubmit, disabled } = props;
	const [ rootId ] = useState(() => 'desk-root-' + Math.random().toString(36).slice(2));
	const [ blocks ] = useState(() => parts.length ? parts.map(part => textBlock(part, documents)) : [ textBlock() ]);
	const [ , refresh ] = useState(0);
	const wrapper = useRef<HTMLDivElement>(null);
	const readonly = !onChange || disabled;
	const sync = () => {
		const root = new M.Block({ id: rootId, type: I.BlockType.Page, childrenIds: blocks.map(block => block.id), content: {}, fields: {} });
		const tree = [ root, ...blocks ];
		S.Block.set(rootId, tree);
		S.Block.setStructure(rootId, tree);
		S.Block.updateStructureParents(rootId);
		S.Block.updateNumbers(rootId);
	};

	useLayoutEffect(() => {
		sync();
		refresh(n => n + 1);
		return () => S.Block.clear(rootId);
	}, []);

	const publish = (structure = false) => {
		if (structure) sync();
		const next = blocks.map(({ content, fields }) => ({
			type: 'text' as const, text: content.text, style: content.style, checked: content.checked,
			lang: fields.lang || undefined, marks: U.Common.objectCopy(content.marks || []),
		}));
		onChange?.(next, next.map(part => part.text).join('\n'));
		refresh(n => n + 1);
	};

	const save = (id: string, content: Partial<I.ContentText>, fields?: any) => {
		if (readonly || !wrapper.current) return;
		S.Block.updateContent(rootId, id, U.Common.objectCopy(content));
		if (fields) S.Block.update(rootId, id, { fields: { ...S.Block.getLeaf(rootId, id)?.fields, ...fields } });
		publish();
	};

	// BlockText populates its editable DOM in an effect. Move the caret after
	// those child effects, before the next keystroke can reach the old block.
	const [ selection, setSelection ] = useState<{ id: string; from: number }>(null);
	const caret = (id: string, from: number) => setSelection({ id, from });
	useEffect(() => {
		if (!selection || readonly) return;
		const { id, from } = selection;
		const node = U.Dom.select('.editable', U.Dom.get('block-' + id));
		if (!node) return;
		node.focus({ preventScroll: true });
		focus.set(id, { from, to: from }, false);
		const offset = Mark.modelToDom(from, node);
		const range = U.Dom.getTextRange(node, offset, offset);
		window.getSelection()?.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
	}, [ selection ]);
	const replace = (id: string, range: I.TextRange, insert: string, mark?: I.Mark) => {
		const block = S.Block.getLeaf(rootId, id);
		if (!block) return;
		const { text, marks } = block.content;
		const before = Mark.cutRange(marks, 0, range.from);
		const after = Mark.cutRange(marks, range.to, text.length);
		const end = range.from + insert.length;
		const next = before.concat(mark ? [ mark ] : [], Mark.adjust(after, 0, end));
		save(id, { text: text.slice(0, range.from) + insert + text.slice(range.to), marks: next });
		caret(id, end);
	};

	const chooseObject = (id: string, range: I.TextRange) => {
		const element = U.Dom.get('block-' + id);
		if (!element) return;
		// A closing search menu can still receive Enter during its exit animation.
		let selected = false;
		chooseDeskDocument(element, doc => {
			if (selected) return;
			selected = true;
			replace(id, range, placeholder + ' ', {
				type: I.MarkType.Mention, param: target(doc), range: { from: range.from, to: range.from + 1 },
			});
		});
	};

	useImperativeHandle(ref, () => ({
		focus: () => caret(blocks[0].id, 0),
		attach: () => {
			const { focused, range } = focus.state;
			const current = blocks.find(block => block.id === focused);
			const last = blocks[blocks.length - 1];
			const end = last.getLength();
			chooseObject(current?.id || last.id, current ? range : { from: end, to: end });
		},
	}));

	const onMenuAdd = (id: string, text: string, range: I.TextRange, marks: I.Mark[]) => {
		const from = range.from - 1;
		const rect = U.Dom.getSelectionRect();
		S.Common.filterSet(range.from, '');
		S.Menu.open('blockAdd', {
			element: '#block-' + id, classNameWrap: 'fromBlock', commonFilter: true,
			rect: rect ? { ...rect, y: rect.y + window.scrollY } : null,
			onClose: () => S.Common.filterSet(0, ''),
			data: {
				rootId, blockId: id, sections: sections(),
				onSelect: (_, item) => {
					save(id, { text, marks: Mark.adjust(marks, from, -1) });
					if (item.itemId === 'existingPage') {
						window.setTimeout(() => chooseObject(id, { from, to: from }), 0);
					} else {
						save(id, { style: item.itemId });
						caret(id, from);
					};
				},
			},
		});
	};

	const onKeyDown = (event: React.KeyboardEvent, text: string, marks: I.Mark[], range: I.TextRange, { block }: I.BlockComponent) => {
		if (readonly || S.Menu.isOpen('blockAdd')) return;
		if (event.key === 'Enter') event.stopPropagation();
		const index = blocks.findIndex(item => item.id === block.id);
		if (index < 0) return;
		if ((event.key === 'Enter') && (event.ctrlKey || event.metaKey) && onSubmit) {
			event.preventDefault();
			onSubmit();
			return;
		};
		if ((event.key === 'Enter') && !event.shiftKey && !block.isTextCode()) {
			event.preventDefault();
			if (!text && !block.isTextParagraph()) {
				save(block.id, { style: I.TextStyle.Paragraph });
				return;
			};
			const next = textBlock({
				type: 'text', style: block.isTextList() ? block.content.style : I.TextStyle.Paragraph,
				text: text.slice(range.to), marks: Mark.cutRange(marks, range.to, text.length),
			});
			S.Block.updateContent(rootId, block.id, { text: text.slice(0, range.from), marks: Mark.cutRange(marks, 0, range.from) });
			blocks.splice(index + 1, 0, next);
			publish(true);
			caret(next.id, 0);
			return;
		};

		const back = (event.key === 'Backspace') && !range.to;
		const forward = (event.key === 'Delete') && (range.from === text.length);
		if ((back && index) || (forward && blocks[index + 1])) {
			event.preventDefault();
			const left = blocks[back ? index - 1 : index];
			const right = blocks[back ? index : index + 1];
			const end = left.getLength();
			S.Block.updateContent(rootId, left.id, {
				text: left.getText() + right.getText(),
				marks: left.content.marks.concat(Mark.adjust(right.content.marks, 0, end)),
			});
			blocks.splice(blocks.indexOf(right), 1);
			publish(true);
			caret(left.id, end);
			return;
		};
		if ((range.from !== range.to) && block.canHaveMarks()) {
			for (const { key, type } of keyboard.getMarkParam()) {
				if (type === I.MarkType.Link) continue;
				keyboard.shortcut(key, event, () => {
					event.preventDefault();
					save(block.id, { marks: Mark.toggle(marks, { type, range }) });
					focus.setWithTimeout(block.id, range, 0);
				});
			};
		};
	};

	const onPaste = (_, { block }: I.BlockComponent, data: { text: string }) => {
		const { range } = focus.state;
		const route = hostedDocumentLink(data.text, window.location.origin) || getObjectLink(data.text);
		if (route && !block.isTextCode()) {
			const { target: id, spaceId, messageId } = U.Common.getLinkParamFromUrl(route);
			if (id && spaceId && !messageId) {
				replace(block.id, range, placeholder + ' ', {
					type: I.MarkType.Mention, param: target({ id, spaceId }), range: { from: range.from, to: range.from + 1 },
				});
				return;
			};
		};
		const link = /^https?:\/\/\S+$/i.test(data.text) && !block.isTextCode();
		replace(block.id, range, data.text, link ? {
			type: I.MarkType.Link, param: data.text, range: { from: range.from, to: range.from + data.text.length },
		} : undefined);
	};

	return (
		<div className="blocks deskBlocks" ref={wrapper}>
			{blocks.map((block, index) => (
				<Block key={block.id} rootId={rootId} block={block} index={index} readonly={readonly}
					isSelectionDisabled={true} isContextMenuDisabled={true}
					onKeyDown={onKeyDown} onKeyUp={() => {}} onMenuAdd={onMenuAdd} onPaste={onPaste}
					localEditor={{
						toolbarTop: () => wrapper.current?.closest('fieldset')?.getBoundingClientRect().top,
						save, chooseObject, placeholder: blocks.length === 1 ? props.placeholder : '',
						renderMention: param => <DeskDocumentLink document={asDocument(param)} inline={true} />,
					}} />
			))}
		</div>
	);
});
