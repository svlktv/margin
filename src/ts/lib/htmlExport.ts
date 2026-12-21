import * as I from 'Interface';
import Mark from './mark';
import { dispatcher } from './api/dispatcher';
import { translate } from './translate';
import sanitizeFilename from 'sanitize-filename';
import stylesheet from '../../scss/margin-export.css?inline';
import { type SitePlan } from './siteScope';
import { type PublicationPage } from './publisherProtocol';

type Details = { name?: string; fileExt?: string };
type ObjectView = {
	rootId: string;
	blocks: I.Block[];
	details: { id: string; details: Details }[];
	restrictions?: { object: I.RestrictionObject[] };
};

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

type SiteNavigation = { paths: Map<string, string>; names: Map<string, string>; children: string[] };

const addContents = (main: HTMLElement, navigation: SiteNavigation) => {
	if (!navigation?.children.length) return;
	const existing = new Set(Array.from(main.querySelectorAll('a[href]'), link => link.getAttribute('href')));
	const ids = navigation.children.filter(id => navigation.paths.has(id) && !existing.has(navigation.paths.get(id)));
	if (!ids.length) return;
	const list = add(add(main, 'nav'), 'ul');
	for (const id of ids) {
		addLink(add(list, 'li'), navigation.names.get(id), navigation.paths.get(id));
	};
};

const renderPage = async (object: ObjectView, exportedPaths: Map<string, string>, signal: AbortSignal, navigation?: SiteNavigation, publishing = false) => {
	const { doc, main } = createDocument(getTitle(object));
	if (exportedPaths.size && exportedPaths.get(object.rootId) !== 'index.html') {
		addLink(add(main, 'nav'), translate('marginExportContents'), 'index.html');
	};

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
				case I.BlockType.Link: {
					const href = linkTo(content.targetBlockId);
					const name = (!publishing || href) && (navigation?.names.get(content.targetBlockId) || details.get(content.targetBlockId)?.name);
					addLink(add(element, 'p'), name || translate('marginExportLinkedPage'), href);
					break;
				};
				case I.BlockType.File: await renderFile(element, content); break;
			};
			await renderChildren(element, block.childrenIds);
		};
	};
	await renderChildren(main, blocks.get(object.rootId).childrenIds);
	addContents(main, navigation);
	return doc;
};

const publishable = (object: ObjectView) => S.Block.isAllowed(object.restrictions?.object, [ I.RestrictionObject.Publish ], true);

export const renderPublicationPage = async (spaceId: string, objectId: string, signal: AbortSignal) => {
	const object = await getObject(spaceId, objectId);
	if (!publishable(object)) throw new Error(translate('marginPublishRestricted'));
	const document = await renderPage(object, new Map(), signal, undefined, true);
	return { file: 'index.html', title: getTitle(object), language: document.documentElement.lang, body: document.body.innerHTML };
};

const checkSession = (accountId: string, signal: AbortSignal) => {
	if (signal.aborted || !accountId || S.Auth.account?.id !== accountId) throw new Error('Export cancelled');
};

const renderSite = async function* (plan: SitePlan, signal: AbortSignal, publishing: boolean) {
	const accountId = S.Auth.account?.id;
	const { scope, entries } = plan;
	const paths = new Map(entries.map(({ id }) => [ id, id === scope.rootId && scope.kind === 'branch' ? 'index.html' : `page-${id}.html` ]));
	const names = new Map(entries.map(({ id, title }) => [ id, title ]));
	if (scope.kind === 'project') {
		const { doc, main } = createDocument(plan.title);
		const levels = [add(add(main, 'nav'), 'ul')];
		for (const entry of entries) {
			while (levels.length > entry.depth + 1) levels.pop();
			if (levels.length <= entry.depth) levels.push(add(levels[levels.length - 1].lastElementChild, 'ul'));
			addLink(add(levels[entry.depth], 'li'), entry.title, paths.get(entry.id));
		};
		yield { file: 'index.html', title: plan.title, document: doc };
	};
	for (const { id, title, isCollection } of entries) {
		checkSession(accountId, signal);
		const file = paths.get(id);
		const navigation = { paths, names, children: plan.children.get(id) || [] };
		if (isCollection) {
			const { doc, main } = createDocument(title);
			if (file !== 'index.html') addLink(add(main, 'nav'), translate('marginExportContents'), 'index.html');
			addContents(main, navigation);
			yield { file, title, document: doc };
			continue;
		};
		const object = await getObject(scope.spaceId, id);
		checkSession(accountId, signal);
		if (publishing && !publishable(object)) throw new Error(translate('marginPublishRestricted'));
		const document = await renderPage(object, paths, signal, navigation, publishing);
		checkSession(accountId, signal);
		yield { file, title: getTitle(object), document };
	};
};

export const renderPublicationSite = async (plan: SitePlan, signal: AbortSignal) => {
	const pages: PublicationPage[] = [];
	for await (const { file, title, document } of renderSite(plan, signal, true)) {
		pages.push({ file, title, language: document.documentElement.lang, body: document.body.innerHTML });
	};
	return pages;
};

const saveDownload = (blob: Blob, name: string) => {
	const url = URL.createObjectURL(blob);
	const anchor = document.createElement('a');
	anchor.href = url;
	anchor.download = name;
	anchor.click();
	window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

export const downloadSite = async (plan: SitePlan, signal: AbortSignal) => {
	const accountId = S.Auth.account?.id;
	const { default: JSZip } = await import('jszip');
	const archive = new JSZip();
	for await (const { file, document } of renderSite(plan, signal, false)) {
		archive.file(file, serializeDocument(document));
	};
	const blob = await archive.generateAsync({ type: 'blob', compression: 'DEFLATE' });
	checkSession(accountId, signal);
	saveDownload(blob, fileName(plan.title, 'zip'));
};

export const downloadHtml = async (spaceId: string, objectIds: string[], signal: AbortSignal) => {
	const accountId = S.Auth.account?.id;
	const ids = [...new Set(objectIds.filter(Boolean))];
	if (!ids.length) throw new Error('No objects selected');
	checkSession(accountId, signal);
	const paths = new Map(ids.map((id, index) => [ id, `page-${index + 1}.html` ]));
	let blob: Blob;
	let name: string;
	if (ids.length === 1) {
		const object = await getObject(spaceId, ids[0]);
		checkSession(accountId, signal);
		blob = new Blob([serializeDocument(await renderPage(object, new Map(), signal))], { type: 'text/html;charset=utf-8' });
		name = fileName(getTitle(object), 'html');
	} else {
		const { default: JSZip } = await import('jszip');
		const archive = new JSZip();
		const { doc, main } = createDocument(translate('marginExportContents'));
		const list = add(add(main, 'nav'), 'ul');
		for (const id of ids) {
			checkSession(accountId, signal);
			const object = await getObject(spaceId, id);
			checkSession(accountId, signal);
			archive.file(paths.get(id), serializeDocument(await renderPage(object, paths, signal)));
			addLink(add(list, 'li'), getTitle(object), paths.get(id));
		};
		archive.file('index.html', serializeDocument(doc));
		blob = await archive.generateAsync({ type: 'blob', compression: 'DEFLATE' });
		name = 'margin-pages.zip';
	};
	checkSession(accountId, signal);
	saveDownload(blob, name);
};
