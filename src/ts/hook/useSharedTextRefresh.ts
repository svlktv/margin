import { useEffect } from 'react';
import { runInAction } from 'mobx';
import * as I from 'Interface';
import { dispatcher } from 'Lib/api/dispatcher';
import { focus } from 'Lib/focus';

const REFRESH_INTERVAL = 3000;
const IDLE_INTERVAL = 12000;
const INPUT_SETTLE_TIME = 500;

/**
 * An open shared document can miss a text event even after Heart has merged
 * the change into its local vault. Read the local text on the foreground page
 * to recover those updates without reopening the document.
 */
export default function useSharedTextRefresh (
	rootId: string,
	spaceId: string,
	accountId: string,
	enabled: boolean,
) {
	useEffect(() => {
		if (!enabled || !accountId || !spaceId || !rootId) return;

		let disposed = false;
		let pending = false;
		let lastRequest = 0;
		let lastInput = 0;
		const onInput = (event: Event) => {
			if (event.target instanceof Element && event.target.closest('#page.isFull .editor [contenteditable="true"]')) {
				lastInput = Date.now();
			};
		};
		const canRefresh = () => {
			const view = U.Space.getSpaceviewBySpaceId(spaceId);
			return !disposed && S.Auth.account?.id === accountId && S.Common.space === spaceId &&
				S.Common.isActiveTab && document.visibilityState === 'visible' &&
				!keyboard.isComposition && Date.now() - lastInput >= INPUT_SETTLE_TIME &&
				view?.isShared && view.isLocalOk && !view.isAccountRemoving && !view.isAccountDeleted;
		};

		const refresh = () => {
			if (pending || !canRefresh()) return;
			const now = Date.now();
			if (now - lastRequest < IDLE_INTERVAL && !S.Presence.getTypers(rootId).length) return;

			// A snapshot must never overwrite text typed or received after its request began.
			const candidates = new Map<string, { block: I.Block; text: string; marks: I.Mark[]; version: number }>();
			for (const block of S.Block.getBlocks(rootId)) {
				if (!block.isText() || block.id === focus.state.focused) continue;
				const write = U.Data.getTextWriteState(block);
				if (write?.pending) continue;
				candidates.set(block.id, {
					block, text: block.getText(), marks: block.content.marks, version: write?.version || 0,
				});
			};
			if (!candidates.size) return;

			pending = true;
			lastRequest = now;
			dispatcher.request('ObjectShow', { objectId: rootId, traceId: '', spaceId }, message => {
				pending = false;
				if (message.error.code || !canRefresh()) return;

				runInAction(() => {
					for (const incoming of message.objectView.blocks) {
						const before = candidates.get(incoming.id);
						if (!before || incoming.type !== I.BlockType.Text || incoming.id === focus.state.focused) continue;
						const block = S.Block.getLeaf(rootId, incoming.id);
						if (block !== before.block || block.getText() !== before.text || block.content.marks !== before.marks) continue;
						const write = U.Data.getTextWriteState(block);
						if (write?.pending || (write?.version || 0) !== before.version) continue;

						const { text, marks } = incoming.content;
						if (text !== before.text || !U.Common.compareJSON(marks || [], before.marks || [])) {
							S.Block.updateContent(rootId, incoming.id, { text, marks });
						};
					};
				});
			});
		};

		window.addEventListener('keydown', onInput, true);
		window.addEventListener('input', onInput, true);
		const timer = window.setInterval(refresh, REFRESH_INTERVAL);
		return () => {
			disposed = true;
			window.clearInterval(timer);
			window.removeEventListener('input', onInput, true);
			window.removeEventListener('keydown', onInput, true);
		};
	}, [ rootId, spaceId, accountId, enabled ]);
};
