import { afterEach, expect, it, vi } from 'vitest';
import { useCommonSpace } from './commonSpace';
import { requestTeamDesk } from './serviceDeskProtocol';
import { teamProfile } from './web/hosted';

let dispose: () => void;
vi.mock('react', () => ({
	useEffect: (effect: () => () => void) => { dispose = effect(); },
}));
vi.mock('Interface', () => ({}));
vi.mock('./serviceDeskProtocol', () => ({
	requestTeamDesk: vi.fn(async () => ({ data: { owner: false } })),
}));
vi.mock('./web/hosted', () => ({
	hostedWeb: true,
	teamServer: true,
	teamProfile: vi.fn(async () => ({ profile: 'alice' })),
}));

afterEach(() => {
	dispose?.();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it('slows shared-space checks when hidden and refreshes immediately on return', async () => {
	vi.useFakeTimers();
	const page = Object.assign(new EventTarget(), { hidden: false });
	vi.stubGlobal('document', page);
	vi.stubGlobal('window', Object.assign(new EventTarget(), { setInterval, clearInterval }));
	vi.stubGlobal('navigator', {});
	vi.stubGlobal('localStorage', { setItem: vi.fn() });
	vi.stubGlobal('S', { Common: { space: 'team' }, Auth: { account: { id: 'alice' } } });

	useCommonSpace('alice');
	await vi.advanceTimersByTimeAsync(6000);
	expect(teamProfile).toHaveBeenCalledTimes(2);
	expect(requestTeamDesk).toHaveBeenCalledTimes(2);
	vi.clearAllMocks();

	page.hidden = true;
	page.dispatchEvent(new Event('visibilitychange'));
	await vi.advanceTimersByTimeAsync(60000);
	expect(teamProfile).toHaveBeenCalledTimes(3);
	expect(requestTeamDesk).toHaveBeenCalledTimes(3);

	page.hidden = false;
	page.dispatchEvent(new Event('visibilitychange'));
	window.dispatchEvent(new Event('focus'));
	await vi.advanceTimersByTimeAsync(0);
	expect(requestTeamDesk).toHaveBeenCalledTimes(4);
	await vi.advanceTimersByTimeAsync(6000);
	expect(requestTeamDesk).toHaveBeenCalledTimes(5);

	dispose();
	page.dispatchEvent(new Event('visibilitychange'));
	await vi.advanceTimersByTimeAsync(18000);
	expect(teamProfile).toHaveBeenCalledTimes(5);
});
