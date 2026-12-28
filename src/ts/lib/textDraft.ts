import { teamServer } from './web/hosted';

interface Draft {
	key: string;
	text: string;
	timer: number;
}

const pending = new Map<string, Draft>();
const failed = new Map<string, string>();
const event = 'margin-text-draft';
const scope = (rootId: string) => 'margin-editor:' + S.Auth.account?.id + ':' + rootId + ':';

function notify () {
	window.dispatchEvent(new Event(event));
}

if (teamServer) {
	window.addEventListener('beforeunload', e => {
		if (!pending.size && !failed.size) return;
		e.preventDefault();
		e.returnValue = true;
	});
}

// Capture input before the debounce. Failed drafts remain separate from subsequent edits.
export function captureText (rootId: string, blockId: string, text: string) {
	if (!teamServer || !S.Auth.account?.id) return;
	const id = scope(rootId) + blockId;
	const previous = pending.get(id);
	if (previous) window.clearTimeout(previous.timer);
	const key = previous?.key || id + ':' + crypto.randomUUID();
	const timer = window.setTimeout(() => {
		const draft = pending.get(id);
		if (draft?.key === key) reportFailure(id, draft);
	}, 15000);
	pending.set(id, { key, text, timer });
	try {
		sessionStorage.setItem(key, text);
	} catch {
		if (!previous) Preview.toastShow({ text: translate('marginDraftFull') });
	};
}

function reportFailure (id: string, draft: Draft) {
	pending.delete(id);
	failed.set(draft.key, draft.text);
	notify();
	Preview.toastShow({ text: translate('marginDraftFailed') });
}

export function updateDraftText (rootId: string, blockId: string, text: string) {
	if (teamServer && pending.has(scope(rootId) + blockId)) captureText(rootId, blockId, text);
}

export function trackText (rootId: string, blockId: string, text: string) {
	if (!teamServer) return;
	const id = scope(rootId) + blockId;
	const draft = pending.get(id);
	if (!draft || (draft.text !== text)) return;

	return (message: any) => {
		// A delayed response must not discard a later revision, even after an undo.
		if (pending.get(id) !== draft) return;
		window.clearTimeout(draft.timer);
		if (message.error.code) {
			reportFailure(id, draft);
		} else {
			pending.delete(id);
			removeDraft(draft.key);
		};
	};
}

export function removeDraft (key: string) {
	failed.delete(key);
	try {
		sessionStorage.removeItem(key);
	} catch {
		// Storage was unavailable when the edit was made.
	};
	notify();
}

export function watchDrafts (rootId: string, update: (items: [string, string][]) => void) {
	if (!teamServer) return;
	const start = scope(rootId);
	const refresh = () => {
		const drafts = new Map<string, string>();
		const active = new Set(Array.from(pending.values(), draft => draft.key));
		try {
			for (const key of Object.keys(sessionStorage)) {
				if (key.startsWith(start) && !active.has(key)) drafts.set(key, sessionStorage.getItem(key));
			};
		} catch {
			// Fall back to in-memory edits when browser storage is disabled.
		};
		for (const [ key, text ] of failed) {
			if (key.startsWith(start)) drafts.set(key, text);
		};
		update(Array.from(drafts));
	};
	refresh();
	window.addEventListener(event, refresh);
	return () => window.removeEventListener(event, refresh);
}
