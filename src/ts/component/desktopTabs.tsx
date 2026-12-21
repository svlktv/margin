import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import type { RouteParam } from 'Interface';
import { desktopTabs, type DesktopTab } from 'Lib/web/desktopTabs';
import Close from './util/icons/common/close';
import Plus from './util/icons/plus/menu';
import Pin from './util/icons/menu/action/pin';
import 'scss/component/desktopTabs.scss';

const DesktopTabs = () => {
	const { pathname } = useLocation();
	const accountId = S.Auth.account?.id || '';
	const { tabs, activeId, pendingId } = useSyncExternalStore(desktopTabs.subscribe, desktopTabs.getSnapshot);
	const visible = !!accountId && pathname.startsWith('/main/') && (!S.Common.pin || keyboard.isPinChecked);
	const ref = useRef<HTMLElement>(null);

	useEffect(() => desktopTabs.attach((tab, complete, fail) => {
		let finished = false;
		const switchingSpace = !tab.route && tab.spaceId && tab.spaceId !== S.Common.space;
		const route = tab.route || '/main/void/empty';
		const expected = U.Router.build(U.Router.getParam(route));
		const params: Partial<RouteParam> = {
			updateTabRoute: false,
			onRouteChange: () => {
				if (finished) return;
				const path = U.Router.history.location.pathname;
				if (path.startsWith('/auth/')) {
					finished = true;
					fail();
					return;
				};
				if (switchingSpace ? path.startsWith('/main/blank') : path !== expected) return;
				finished = true;
				complete();
				S.Common.isPinnedSet(!!desktopTabs.active()?.isPinned);
				keyboard.setWindowTitle();
			},
			onRouteError: () => {
				finished = true;
				fail();
			},
		};
		if (switchingSpace) {
			U.Router.switchSpace(tab.spaceId, '', false, params, false);
		} else {
			U.Router.go(route, params);
		};
	}), []);

	useEffect(() => {
		if (accountId) desktopTabs.setOwner(accountId);
	}, [ accountId ]);

	useEffect(() => {
		if (!visible) return;
		const handler = (event: KeyboardEvent) => {
			if (event.repeat || event.isComposing || S.Popup.isOpen()) return;
			const mod = event.ctrlKey || event.metaKey;
			const key = event.key.toLowerCase();
			let action: () => void;
			if (mod && !event.altKey && !event.shiftKey && key === 't') action = () => { desktopTabs.open(); };
			if (mod && !event.altKey && !event.shiftKey && key === 'w') action = () => desktopTabs.close();
			if (event.ctrlKey && !event.altKey && key === 'tab') action = () => desktopTabs.step(event.shiftKey ? -1 : 1);
			if (mod && event.altKey && !event.shiftKey && key === 'arrowleft') action = () => desktopTabs.step(-1);
			if (mod && event.altKey && !event.shiftKey && key === 'arrowright') action = () => desktopTabs.step(1);
			if (!action) return;
			event.preventDefault();
			event.stopPropagation();
			action();
		};
		window.addEventListener('keydown', handler, true);
		return () => window.removeEventListener('keydown', handler, true);
	}, [ visible ]);

	useEffect(() => {
		document.getElementById(activeId)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}, [ activeId, visible ]);

	if (!visible) return null;

	const newTab = translate('electronMenuNewTab');
	const closeTab = translate('electronMenuCloseTab');
	const menu = (tab: DesktopTab, element: HTMLElement) => {
		if (pendingId) return;
		const options = [];
		if (tab.route) options.push({ id: 'pin', name: translate(tab.isPinned ? 'electronMenuTabUnpin' : 'electronMenuTabPin') });
		if (!tab.isPinned) options.push({ id: 'close', name: translate('electronMenuTabClose') });
		if (tab.id === activeId && tabs.some(other => other.id !== activeId && !other.isPinned)) {
			options.push({ id: 'others', name: translate('electronMenuTabCloseOtherTabs') });
		};
		S.Menu.open('select', {
			element,
			offsetY: 4,
			className: 'fixed',
			classNameWrap: 'fromHeader',
			data: {
				options,
				onSelect: (_, option) => {
					if (option.id === 'pin') {
						desktopTabs.pin(tab.id, !tab.isPinned);
						S.Common.isPinnedSet(!!desktopTabs.active()?.isPinned);
					};
					if (option.id === 'close') desktopTabs.close(tab.id);
					if (option.id === 'others') desktopTabs.closeOthers(tab.id);
				},
			},
		});
	};

	return (
		<nav ref={ref} className="marginDesktopTabs" aria-label={translate('marginDesktopTabs')} aria-busy={!!pendingId}>
			<div className="marginDesktopTabList">
				{tabs.map((tab, index) => {
					const title = tab.title || newTab;
					return (
						<div className="marginDesktopTab" key={tab.id} data-active={tab.id === activeId}>
							<button
								type="button"
								id={tab.id}
								className="marginDesktopTabTitle"
								title={title}
								aria-current={tab.id === activeId ? 'page' : undefined}
								onClick={() => desktopTabs.activate(tab.id)}
								onContextMenu={event => {
									event.preventDefault();
									menu(tab, event.currentTarget);
								}}
								onKeyDown={event => {
									const keys = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
									if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
										event.preventDefault();
										menu(tab, event.currentTarget);
									} else if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key in keys) {
										event.preventDefault();
										const next = tabs[(keys[event.key] + tabs.length) % tabs.length];
										document.getElementById(next.id)?.focus();
									};
								}}
							>
								{tab.isPinned ? <Pin width="14" height="14" aria-hidden="true" /> : null}
								<span>{title}</span>
							</button>
							{tab.isPinned ? null : (
								<button
									type="button"
									className="marginDesktopTabAction"
									aria-label={`${closeTab} · ${title}`}
									title={closeTab}
									onClick={() => {
										desktopTabs.close(tab.id);
										const next = tabs[index + 1] || tabs[index - 1];
										if (next) document.getElementById(next.id)?.focus();
										else ref.current?.querySelector<HTMLButtonElement>('.marginDesktopNewTab')?.focus();
									}}
								>
									<Close width="12" height="12" aria-hidden="true" />
								</button>
							)}
						</div>
					);
				})}
			</div>
			<button type="button" className="marginDesktopTabAction marginDesktopNewTab" aria-label={newTab} title={newTab} onClick={() => desktopTabs.open()}>
				<Plus width="16" height="16" aria-hidden="true" />
			</button>
		</nav>
	);
};

export default DesktopTabs;
