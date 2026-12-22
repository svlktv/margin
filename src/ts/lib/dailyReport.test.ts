import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { I, S, U, C, Storage } from 'Lib';
import { getPastDailyReports } from './dailyReport';
import { reportSpaceMarker } from './reportSpace';

vi.mock('Lib', async () => ({
	I: await import('Interface'),
	S: { Auth: { account: { id: 'alice' } } },
	C: { ObjectSearch: vi.fn() },
	Storage: { getAccountKey: vi.fn() },
	U: {
		Space: { getList: vi.fn(), getParticipantId: (space: string, id: string) => `${space}:${id}` },
		Subscription: { getBaseFilters: ({ filters }) => filters },
	},
	translate: (key: string) => key,
}));

const source = 'urn:margin:daily-report:';
const page = (id: string, day: string) => ({ id, layout: I.ObjectLayout.Page, source: source + day });
const personal = { targetSpaceId: 'personal', spaceAccessType: I.SpaceAccessType.Personal };

beforeEach(() => {
	vi.resetAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(new Date('2026-03-01T22:00:00Z'));
	S.Auth.account.id = 'alice';
});

afterEach(() => vi.useRealTimers());

test('queries only the author’s personal report channels and uses the report day to order past entries', async () => {
	const privateSpace = (id: string, accountId: string, description = reportSpaceMarker) => ({
		targetSpaceId: id, creator: `${id}:${accountId}`, spaceAccessType: I.SpaceAccessType.Private, description,
	});
	vi.mocked(Storage.getAccountKey).mockReturnValue('older-personal');
	vi.mocked(U.Space.getList).mockReturnValue([
		personal,
		privateSpace('older-personal', 'alice', ''),
		privateSpace('other-owner', 'bob'),
		privateSpace('plain-project', 'alice', ''),
		{ ...privateSpace('team', 'alice'), spaceAccessType: I.SpaceAccessType.Shared },
	]);
	vi.mocked(C.ObjectSearch).mockImplementation((spaceId, _filters, _sorts, _keys, _text, _offset, _limit, reply) => {
		const records = spaceId === 'personal' ? [
			page('older', '2026-02-27'), page('today', '2026-03-02'), page('malformed', '2026-02-28-extra'),
		] : [page('yesterday', '2026-03-01')];
		reply({ error: { code: 0 }, records });
	});

	const reports = await getPastDailyReports('alice');
	expect(vi.mocked(C.ObjectSearch).mock.calls.map(([spaceId]) => spaceId)).toEqual([ 'personal', 'older-personal' ]);
	expect(reports.map(({ day, id }) => [day, id])).toEqual([
		[ '2026-03-01', 'yesterday' ], [ '2026-02-27', 'older' ],
	]);
});

test('drops results when the active account changes during a search', async () => {
	vi.mocked(U.Space.getList).mockReturnValue([personal]);
	vi.mocked(C.ObjectSearch).mockImplementation((_spaceId, _filters, _sorts, _keys, _text, _offset, _limit, reply) => {
		S.Auth.account.id = 'bob';
		reply({ error: { code: 0 }, records: [page('alice-doc', '2026-03-01')] });
	});

	await expect(getPastDailyReports('alice')).rejects.toThrow('marginDailyReportPersonalSpaceRequired');
});
