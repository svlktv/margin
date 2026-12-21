import { afterEach, describe, expect, it, vi } from 'vitest';
import { DesktopTabs } from './desktopTabs';

afterEach(() => vi.unstubAllGlobals());

describe('DesktopTabs', () => {
	it('keeps the active document when opening a background tab', () => {
		const tabs = new DesktopTabs();
		tabs.updateActive({ route: '/main/edit/first', title: 'First' });
		const navigate = vi.fn();
		tabs.attach(navigate);

		tabs.open({ route: '/main/edit/second', title: 'Second' }, false);
		tabs.open({ route: '/main/edit/second', title: 'Second' }, false);

		expect(tabs.active()?.title).toBe('First');
		expect(tabs.getSnapshot().tabs).toHaveLength(2);
		expect(navigate).not.toHaveBeenCalled();
	});

	it('closes the old tab after navigation and keeps it when navigation fails', () => {
		const tabs = new DesktopTabs();
		tabs.updateActive({ route: '/main/edit/first', title: 'First' });
		tabs.open({ route: '/main/edit/second', title: 'Second' }, false);
		const old = tabs.active();
		const target = tabs.find('/main/edit/second');
		tabs.attach((_, complete, fail) => {
			tabs.updateActive({ title: 'Unexpected metadata during the switch' });
			fail();
			complete();
		});
		tabs.close();

		expect(tabs.active()).toEqual(old);
		expect(tabs.getSnapshot().tabs).toHaveLength(2);
		expect(tabs.getSnapshot().pendingId).toBe('');

		tabs.attach((_, complete) => complete());
		tabs.close();
		expect(tabs.active()).toEqual(target);
		expect(tabs.getSnapshot().tabs).toEqual([ target ]);
	});

	it('restores tabs per account and persists only tab metadata', () => {
		const storage = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => storage.get(key),
			setItem: (key: string, value: string) => storage.set(key, value),
		});
		const tabs = new DesktopTabs();
		tabs.setOwner('first');
		tabs.attach((_, complete) => complete());
		const payload = { title: 'Project', route: '/main/edit/project', token: 'session-value' };
		tabs.open(payload);
		tabs.pin(tabs.active().id, true);

		const reopened = new DesktopTabs();
		reopened.setOwner('second');
		expect(reopened.active().title).toBe('');
		reopened.setOwner('first');
		expect(reopened.active()).toMatchObject({ title: 'Project', route: '/main/edit/project', isPinned: true });
		expect(storage.get('margin:desktop-tabs:first')).not.toContain('session-value');
	});
});
