export interface DesktopTabData {
	route?: string;
	title?: string;
	spaceId?: string;
	isPinned?: boolean;
};

export type DesktopTab = DesktopTabData & { id: string };
type Snapshot = { tabs: DesktopTab[]; activeId: string; pendingId: string };
type Navigate = (tab: DesktopTab, complete: () => void, fail: () => void) => void;

export class DesktopTabs {
	private nextId = 0;
	private listeners = new Set<() => void>();
	private navigate: Navigate = null;
	private owner = '';
	private snapshot: Snapshot;

	constructor () {
		const first = this.tab({});
		this.snapshot = { tabs: [ first ], activeId: first.id, pendingId: '' };
	};

	private tab ({ route, title, spaceId, isPinned }: DesktopTabData): DesktopTab {
		return {
			route: typeof route === 'string' && route.startsWith('/main/') ? route : '',
			title: typeof title === 'string' ? title : '',
			spaceId: typeof spaceId === 'string' ? spaceId : '',
			isPinned: isPinned === true,
			id: `margin-tab-${++this.nextId}`,
		};
	};

	getSnapshot = () => this.snapshot;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); };
	};

	attach (navigate: Navigate) {
		this.navigate = navigate;
		return () => { this.navigate = null; };
	};

	private update (next: Partial<Snapshot>) {
		this.snapshot = { ...this.snapshot, ...next };
		this.listeners.forEach(listener => listener());
		if (this.owner && !this.snapshot.pendingId) {
			try {
				localStorage.setItem(`margin:desktop-tabs:${this.owner}`, JSON.stringify(this.snapshot));
			} catch {};
		};
	};

	setOwner (owner: string) {
		if (this.owner === owner) return;
		const hadOwner = !!this.owner;
		this.owner = owner;
		const active = this.active();
		let tabs = [ this.tab(hadOwner ? {} : active || {}) ];
		let activeId = tabs[0].id;
		if (owner) {
			try {
				const saved = JSON.parse(localStorage.getItem(`margin:desktop-tabs:${owner}`) || 'null');
				if (Array.isArray(saved?.tabs) && saved.tabs.length) {
					const restored = saved.tabs.map(item => this.tab(item));
					const index = Math.max(0, saved.tabs.findIndex(item => item.id === saved.activeId));
					tabs = restored;
					activeId = tabs[index].id;
				};
			} catch {};
		};
		this.update({ tabs, activeId, pendingId: '' });
	};

	active () {
		return this.snapshot.tabs.find(tab => tab.id === this.snapshot.activeId);
	};

	find (route: string) {
		return route ? this.snapshot.tabs.find(tab => tab.route === route) : undefined;
	};

	open (data: DesktopTabData = {}, activate = true) {
		if (activate && this.snapshot.pendingId) return false;
		const existing = this.find(data.route);
		if (existing) {
			if (activate) this.activate(existing.id);
			return true;
		};
		const tab = this.tab(data);
		this.update({ tabs: [ ...this.snapshot.tabs, tab ] });
		if (activate) this.activate(tab.id);
		return false;
	};

	activate (id: string, closeId?: string) {
		const { tabs, activeId, pendingId } = this.snapshot;
		const target = tabs.find(tab => tab.id === id);
		if (!target || id === activeId || pendingId || !this.navigate) return;
		this.update({ pendingId: id });
		const fail = () => {
			if (this.snapshot.pendingId === id) this.update({ pendingId: '' });
		};
		const complete = () => {
			if (this.snapshot.pendingId !== id) return;
			this.update({ activeId: id, pendingId: '', tabs: this.snapshot.tabs.filter(tab => tab.id !== closeId) });
		};
		try {
			this.navigate(target, complete, fail);
		} catch (error) {
			fail();
			throw error;
		};
	};

	step (direction: number) {
		const { tabs, activeId } = this.snapshot;
		const index = tabs.findIndex(tab => tab.id === activeId);
		this.activate(tabs[(index + direction + tabs.length) % tabs.length]?.id);
	};

	close (id = this.snapshot.activeId) {
		const { tabs, activeId, pendingId } = this.snapshot;
		if (pendingId) return;
		const index = tabs.findIndex(tab => tab.id === id);
		if (index < 0 || tabs[index].isPinned) return;
		if (id !== activeId) {
			this.update({ tabs: tabs.filter(tab => tab.id !== id) });
			return;
		};
		const next = tabs[index + 1] || tabs[index - 1] || this.tab({});
		if (tabs.length === 1) this.update({ tabs: [ ...tabs, next ] });
		this.activate(next.id, id);
	};

	closeOthers (id: string) {
		if (this.snapshot.pendingId || id !== this.snapshot.activeId) return;
		this.update({ tabs: this.snapshot.tabs.filter(tab => tab.id === id || tab.isPinned) });
	};

	pin (id: string, value: boolean) {
		if (this.snapshot.pendingId) return;
		this.update({ tabs: this.snapshot.tabs.map(tab => tab.id === id ? { ...tab, isPinned: value } : tab) });
	};

	updateActive (data: DesktopTabData) {
		const { activeId, tabs, pendingId } = this.snapshot;
		if (pendingId) return;
		const patch: DesktopTabData = {};
		if (data.route?.startsWith('/main/')) patch.route = data.route;
		if (typeof data.title === 'string') patch.title = data.title;
		if (typeof data.spaceId === 'string') patch.spaceId = data.spaceId;
		const active = this.active();
		if (!Object.keys(patch).some(key => patch[key] !== active?.[key])) return;
		this.update({ tabs: tabs.map(tab => tab.id === activeId ? { ...tab, ...patch } : tab) });
	};
};

export const desktopTabs = new DesktopTabs();
