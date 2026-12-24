import { useLayoutEffect, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import Storage from 'Lib/storage';

const minWidth = 280;
// The two minimum widths add up to the single-pane breakpoint in serviceDesk.scss.
const readerMinWidth = 440;

export function useQueueLayout (accountId: string) {
	const key = 'deskQueueLayout-' + accountId;
	const container = useRef<HTMLDivElement>(null);
	const [ saved, setSaved ] = useState(() => Storage.get(key, true) || {});
	const [ available, setAvailable ] = useState(0);
	const [ preview, setPreview ] = useState<number>();
	const drag = useRef<{ id: number; offset: number }>(null);

	useLayoutEffect(() => {
		const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
		observer.observe(container.current);
		return () => observer.disconnect();
	}, []);

	const maxWidth = Math.max(minWidth, Math.min(J.Size.sidebar.default.max, available - readerMinWidth));
	const clamp = (value: number) => Math.max(minWidth, Math.min(value, maxWidth));
	const automatic = Math.min(available * 0.32, J.Size.sidebar.default.default);
	const width = clamp(preview ?? (Number.isFinite(saved.width) ? saved.width : automatic));
	const collapsed = saved.collapsed === true;
	const save = (next: { width?: number; collapsed: boolean }) => {
		setSaved(next);
		Storage.set(key, next, true);
	};

	const separator: HTMLAttributes<HTMLDivElement> = {
		role: 'separator', tabIndex: 0, 'aria-orientation': 'vertical',
		'aria-label': translate('marginDeskQueue'), 'aria-valuenow': Math.round(width),
		'aria-valuemin': minWidth, 'aria-valuemax': Math.round(maxWidth),
		onPointerDown: e => {
			if (e.button || !e.isPrimary) return;
			e.currentTarget.setPointerCapture(e.pointerId);
			drag.current = { id: e.pointerId, offset: e.clientX - width };
		},
		onPointerMove: e => {
			if (drag.current?.id === e.pointerId) setPreview(clamp(e.clientX - drag.current.offset));
		},
		onPointerUp: e => {
			if (drag.current?.id !== e.pointerId) return;
			save({ collapsed, width: clamp(e.clientX - drag.current.offset) });
		},
		onLostPointerCapture: () => {
			drag.current = null;
			setPreview(undefined);
		},
		onDoubleClick: () => save({ collapsed }),
		onKeyDown: e => {
			const sizes = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: minWidth, End: maxWidth };
			if (!Object.prototype.hasOwnProperty.call(sizes, e.key)) return;
			e.preventDefault();
			e.stopPropagation();
			save({ collapsed, width: clamp(sizes[e.key]) });
		},
	};

	return { container, width, collapsed, separator, toggle: () => save({ width: saved.width, collapsed: !collapsed }) };
}
