import * as I from 'Interface';
import Mark from './mark';
import { dispatcher } from './api/dispatcher';
import { translate } from './translate';
import sanitizeFilename from 'sanitize-filename';

type Details = { name?: string; fileExt?: string };
type ObjectView = {
	rootId: string;
	blocks: I.Block[];
	details: { id: string; details: Details }[];
};

const stylesheet = `
	:root { color-scheme: light dark; font: 16px/1.6 system-ui, sans-serif; }
	body { margin: 0; }
	main { max-width: 760px; margin: 0 auto; padding: 48px 24px; }
	h1, h2, h3, h4, h5 { line-height: 1.25; }
	p { white-space: pre-wrap; overflow-wrap: anywhere; }
	blockquote { margin-inline: 0; padding-inline-start: 1rem; border-inline-start: 2px solid GrayText; white-space: pre-wrap; }
	pre { overflow: auto; padding: .8rem 1rem; background: color-mix(in srgb, CanvasText 6%, Canvas); }
	img, video, audio { display: block; max-width: 100%; }
	img, video { height: auto; }
	table { border-collapse: collapse; }
	td, th { text-align: start; border: 1px solid GrayText; padding: .3rem .6rem; }
	summary { cursor: pointer; }
	.row { display: flex; flex-wrap: wrap; gap: 1rem; }
	.column { flex: 1 1 220px; min-width: 0; }
	.task { list-style-type: none; }
`;

const headings = {
	[I.TextStyle.Header1]: 'h2',
	[I.TextStyle.Header2]: 'h3',
	[I.TextStyle.Header3]: 'h4',
	[I.TextStyle.Header4]: 'h5',
};

const inlineTags = {
	markupbold: 'strong',
	markupitalic: 'em',
	markupstrike: 's',
	markupunderline: 'u',
	markupcode: 'code',
};

const safeLink = (value: string): string => {
	try {
		const url = new URL(value);
		return [ 'https:', 'http:', 'mailto:', 'tel:' ].includes(url.protocol) ? url.href : '';
	} catch {
		return '';
	};
};

const getObject = (spaceId: string, objectId: string) => new Promise<ObjectView>((resolve, reject) => {
	dispatcher.request('ObjectShow', { objectId, spaceId, traceId: '' }, (message: { error: { code: number }; objectView?: ObjectView }) => {
		if (message.error.code || !message.objectView?.blocks.some(block => block.id === message.objectView.rootId)) {
			reject(new Error('Could not read the selected page'));
		} else {
			resolve(message.objectView);
		};
	});
});

const getTitle = (object: ObjectView) => object.details.find(item => item.id === object.rootId)?.details.name || translate('defaultNamePage');

const fileName = (name: string, extension: string) => `${sanitizeFilename(name) || 'margin'}.${extension}`;

const readDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
	const reader = new FileReader();
	reader.onload = () => resolve(String(reader.result));
	reader.onerror = () => reject(reader.error);
	reader.readAsDataURL(blob);
});

const add = <K extends keyof HTMLElementTagNameMap>(parent: ParentNode, tag: K, text?: string) => {
	const element = parent.ownerDocument.createElement(tag);
	if (text !== undefined) element.textContent = text;
	parent.append(element);
	return element;
};

const createDocument = (title: string) => {
	const doc = document.implementation.createHTMLDocument(title);
	const contentPolicy = add(doc.head, 'meta');
	contentPolicy.httpEquiv = 'Content-Security-Policy';
	contentPolicy.content = "default-src 'none'; script-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
	const charset = doc.createElement('meta');
	charset.setAttribute('charset', 'utf-8');
	doc.head.prepend(charset);
	const viewport = add(doc.head, 'meta');
	viewport.name = 'viewport';
	viewport.content = 'width=device-width, initial-scale=1';
	doc.documentElement.lang = S.Common.interfaceLang || 'en';
	add(doc.head, 'style', stylesheet);
	const main = add(doc.body, 'main');
	main.id = 'top';
	add(main, 'h1', title);
	return { doc, main };
};

const serializeDocument = (doc: Document) => `<!doctype html>\n${doc.documentElement.outerHTML}`;

const addLink = (parent: ParentNode, label: string, href: string) => {
	if (href) {
		const link = add(parent, 'a', label);
		link.href = href;
		link.rel = 'noreferrer';
		return link;
	};
	parent.append(parent.ownerDocument.createTextNode(label));
};

const renderPage = async (object: ObjectView, exportedPaths: Map<string, string>, signal: AbortSignal) => {
	const { doc, main } = createDocument(getTitle(object));
	if (exportedPaths.size > 1) addLink(add(main, 'nav'), translate('marginExportContents'), 'index.html');

	const blocks = new Map(object.blocks.map(block => [ block.id, block ]));
	const details = new Map(object.details.map(item => [ item.id, item.details ]));
	const visited = new Set([ object.rootId ]);
	const attachments = new Map<string, string>();
	const linkTo = (id: string) => id === object.rootId ? '#top' : (exportedPaths.get(id) || '');

	const writeFormattedText = (parent: ParentNode, content: I.ContentText) => {
		const template = doc.createElement('template');
		template.innerHTML = Mark.toHtml(content.text, content.marks);
		const append = (node: Node, output: ParentNode) => {
			if (node.nodeType === Node.TEXT_NODE) {
				output.append(doc.createTextNode(Mark.stripZws(node.textContent || '')));
				return;
			};
			if (!(node instanceof Element)) return;
			const tag = node.localName;
			const param = node.getAttribute('data-param') || '';
			if (tag === 'a' || tag === 'markupobject') {
				const href = tag === 'a' ? safeLink(node.getAttribute('href') || '') : linkTo(param);
				output = addLink(output, '', href) || output;
			} else if (inlineTags[tag]) {
				output = add(output, inlineTags[tag]);
			};
			node.childNodes.forEach(child => append(child, output));
		};
		template.content.childNodes.forEach(child => append(child, parent));
	};

	const renderFile = async (parent: ParentNode, content: I.ContentFile) => {
		const id = content.targetObjectId;
		if (!id || content.state !== I.FileState.Done) return;
		if (!/^[\w-]+$/.test(id)) throw new Error('Invalid attachment ID');
		const name = U.File.name(details.get(id)) || translate('marginExportAttachment');
		let source = attachments.get(id);
		if (!source) {
			const response = await fetch(S.Common.fileUrl(id), { signal, redirect: 'error' });
			if (!response.ok) throw new Error('Could not download an attachment');
			const blob = await response.blob();
			const isMedia = /^(image\/(png|jpeg|gif|webp|avif|bmp)|audio\/[\w.+-]+|video\/[\w.+-]+)$/i.test(blob.type);
			source = await readDataUrl(isMedia ? blob : new Blob([blob], { type: 'application/octet-stream' }));
			attachments.set(id, source);
		};
		if (source.startsWith('data:image/')) {
			const image = add(parent, 'img');
			image.src = source;
			image.alt = name;
		} else if (source.startsWith('data:audio/') || source.startsWith('data:video/')) {
			const player = add(parent, source.startsWith('data:audio/') ? 'audio' : 'video');
			player.src = source;
			player.controls = true;
		} else {
			const element = addLink(add(parent, 'p'), name, source);
			element.download = sanitizeFilename(name) || 'attachment';
		};
	};

	const renderChildren = async (parent: ParentNode, ids: string[], cellTag?: 'th' | 'td') => {
		let list: HTMLOListElement | HTMLUListElement;
		for (const id of ids) {
			const block = blocks.get(id);
			if (!block || visited.has(id)) continue;
			visited.add(id);
			const content = block.content;
			let element: ParentNode = cellTag ? add(parent, cellTag) : parent;
			const style = block.type === I.BlockType.Text ? content.style : null;
			const listTag = style === I.TextStyle.Numbered ? 'ol' : [ I.TextStyle.Bulleted, I.TextStyle.Checkbox ].includes(style) ? 'ul' : '';
			if (listTag) {
				if (cellTag || list?.localName !== listTag) list = add(element, listTag);
				element = add(list, 'li');
			} else {
				list = undefined;
			};
			switch (block.type) {
				case I.BlockType.Text: {
					if (style === I.TextStyle.Title) break;
					if (style === I.TextStyle.Code) {
						add(add(element, 'pre'), 'code', content.text);
						break;
					};
					if ([ I.TextStyle.Toggle, I.TextStyle.ToggleHeader1, I.TextStyle.ToggleHeader2, I.TextStyle.ToggleHeader3 ].includes(style)) {
						element = add(element, 'details');
						writeFormattedText(add(element, 'summary'), content);
						break;
					};
					if (style === I.TextStyle.Checkbox) {
						(element as HTMLElement).className = 'task';
						const checkbox = add(element, 'input');
						checkbox.type = 'checkbox';
						checkbox.disabled = true;
						checkbox.defaultChecked = content.checked;
					};
					const text = listTag ? element : add(element, headings[style] || (style === I.TextStyle.Quote ? 'blockquote' : 'p'));
					writeFormattedText(text, content);
					break;
				};
				case I.BlockType.Div: add(element, 'hr'); break;
				case I.BlockType.Layout:
					if (content.style === I.LayoutStyle.TableColumns) continue;
					if ([ I.LayoutStyle.Row, I.LayoutStyle.Column ].includes(content.style)) {
						const layout = add(element, 'div');
						layout.className = content.style === I.LayoutStyle.Row ? 'row' : 'column';
						element = layout;
					};
					break;
				case I.BlockType.Table: element = add(add(element, 'table'), 'tbody'); break;
				case I.BlockType.TableRow:
					await renderChildren(add(element, 'tr'), block.childrenIds, content.isHeader ? 'th' : 'td');
					continue;
				case I.BlockType.Bookmark: {
					const href = safeLink(content.url);
					if (href) addLink(add(element, 'p'), details.get(content.targetObjectId)?.name || href, href);
					break;
				};
				case I.BlockType.Link:
					addLink(add(element, 'p'), details.get(content.targetBlockId)?.name || translate('marginExportLinkedPage'), linkTo(content.targetBlockId));
					break;
				case I.BlockType.File: await renderFile(element, content); break;
			};
			await renderChildren(element, block.childrenIds);
		};
	};
	await renderChildren(main, blocks.get(object.rootId).childrenIds);
	return serializeDocument(doc);
};

export const downloadHtml = async (spaceId: string, objectIds: string[], signal: AbortSignal) => {
	const accountId = S.Auth.account?.id;
	const checkSession = () => {
		if (signal.aborted || !accountId || S.Auth.account?.id !== accountId) throw new Error('Export cancelled');
	};
	const ids = [...new Set(objectIds.filter(Boolean))];
	if (!ids.length) throw new Error('No objects selected');
	checkSession();
	const paths = new Map(ids.map((id, index) => [ id, `page-${index + 1}.html` ]));
	let blob: Blob;
	let name: string;
	if (ids.length === 1) {
		const object = await getObject(spaceId, ids[0]);
		checkSession();
		blob = new Blob([await renderPage(object, paths, signal)], { type: 'text/html;charset=utf-8' });
		name = fileName(getTitle(object), 'html');
	} else {
		const { default: JSZip } = await import('jszip');
		const archive = new JSZip();
		const { doc, main } = createDocument(translate('marginExportContents'));
		const list = add(add(main, 'nav'), 'ul');
		for (const id of ids) {
			checkSession();
			const object = await getObject(spaceId, id);
			checkSession();
			archive.file(paths.get(id), await renderPage(object, paths, signal));
			addLink(add(list, 'li'), getTitle(object), paths.get(id));
		};
		archive.file('index.html', serializeDocument(doc));
		blob = await archive.generateAsync({ type: 'blob', compression: 'DEFLATE' });
		name = 'margin-pages.zip';
	};
	checkSession();
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = name;
	anchor.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
