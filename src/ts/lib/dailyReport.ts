import type { History } from 'history';
import { comparer, reaction } from 'mobx';
import { C, I, J, S, Storage, U, translate } from 'Lib';
import { isReportSpace, reportSpaceMarker, reportSpaceSetting } from './reportSpace';

type Report = { id: string; spaceId: string; layout: I.ObjectLayout };
type PastReport = Report & { day: string };
type RpcReply<T> = T & { error: { code: number } };

const pending = new Map<string, { day: string; operation: Promise<Report> }>();
const reportSource = 'urn:margin:daily-report:';
const reportDate = new Intl.DateTimeFormat('sv-SE', {
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	timeZone: 'Europe/Moscow',
});
const currentReportDay = () => reportDate.format(new Date());

const request = <T>(send: (receive: (message: RpcReply<T>) => void) => void): Promise<T> =>
	new Promise((resolve, reject) => {
		send(message => {
			if (message?.error?.code === 0) {
				resolve(message);
			} else {
				reject(new Error(translate('marginDailyReportError')));
			};
		});
	});

const verifyAccount = (accountId: string) => {
	if (S.Auth.account?.id !== accountId) {
		throw new Error(translate('marginDailyReportPersonalSpaceRequired'));
	};
};

const findSpace = (accountId: string) => {
	const spaces = U.Space.getList();
	const personal = spaces.find(space => space.spaceAccessType === I.SpaceAccessType.Personal);
	if (personal?.targetSpaceId) {
		return personal;
	};
	return spaces.find(space => isReportSpace(space) &&
		space.creator === U.Space.getParticipantId(space.targetSpaceId, accountId));
};

const getReportSpaceId = async (accountId: string): Promise<string> => {
	const storedId = Storage.getAccountKey(reportSpaceSetting, false, accountId);
	const space = findSpace(accountId) || (storedId ? U.Space.getSpaceviewBySpaceId(storedId) : null);
	if (space?.targetSpaceId) {
		if (![ I.SpaceAccessType.Personal, I.SpaceAccessType.Private ].includes(space.spaceAccessType)) {
			throw new Error(translate('marginDailyReportPersonalSpaceRequired'));
		};
		if (storedId !== space.targetSpaceId) {
			Storage.setAccountKey(reportSpaceSetting, space.targetSpaceId, false);
		};
		return space.targetSpaceId;
	};
	if (storedId) {
		throw new Error(translate('marginDailyReportPersonalSpaceRequired'));
	};

	const details = {
		name: translate('marginReportSpace'),
		description: reportSpaceMarker,
		spaceAccessType: I.SpaceAccessType.Private,
		homepage: I.HomePredefinedId.Widget,
	};
	const { objectId: spaceId } = await request<{ objectId: string }>(receive =>
		C.WorkspaceCreate(details, I.Usecase.None, receive),
	);
	verifyAccount(accountId);
	if (!spaceId) {
		throw new Error(translate('marginDailyReportError'));
	};
	Storage.setAccountKey(reportSpaceSetting, spaceId, false);
	await request(receive => C.WorkspaceSetInfo(spaceId, details, receive));
	verifyAccount(accountId);
	return spaceId;
};

const loadOrCreate = async (accountId: string, day: string): Promise<Report> => {
	verifyAccount(accountId);
	const spaceId = await getReportSpaceId(accountId);
	verifyAccount(accountId);
	const source = reportSource + day;
	const filters: I.Filter[] = [{ relationKey: 'source', condition: I.FilterCondition.Equal, value: source }];
	const sorts: I.Sort[] = [{ relationKey: 'createdDate', type: I.SortType.Asc }];
	const { records = [] } = await request<{ records: { id: string; layout: I.ObjectLayout }[] }>(receive =>
		C.ObjectSearch(spaceId, filters, sorts, [ 'id', 'layout' ], '', 0, 1, receive),
	);
	verifyAccount(accountId);

	const existing = records[0];
	if (existing?.id) {
		return { id: existing.id, spaceId, layout: existing.layout };
	};

	const details = {
		name: U.String.sprintf(translate('marginDailyReportTitle'), day),
		source,
	};
	const created = await request<{ objectId: string; details?: { layout?: I.ObjectLayout } }>(receive =>
		C.ObjectCreate(details, [], '', J.Constant.typeKey.page, spaceId, receive),
	);
	verifyAccount(accountId);

	if (!created.objectId) {
		throw new Error(translate('marginDailyReportError'));
	};

	return { id: created.objectId, spaceId, layout: created.details?.layout ?? I.ObjectLayout.Page };
};

const ensureDailyReport = (accountId: string, day: string) => {
	const key = `margin:daily-report:${accountId}`;
	const previous = pending.get(key);
	if (previous?.day === day) {
		return previous.operation;
	};
	const load = () => loadOrCreate(accountId, day);
	const run = () => Promise.resolve(navigator.locks ? navigator.locks.request(key, load) : load());
	const ready = previous ? previous.operation.catch(() => undefined) : Promise.resolve();
	const operation = ready.then(run).finally(() => {
		if (pending.get(key)?.operation === operation) {
			pending.delete(key);
		};
	});
	pending.set(key, { day, operation });
	return operation;
};

export const openDailyReport = async () => {
	const accountId = S.Auth.account?.id;
	if (!accountId) {
		throw new Error(translate('marginDailyReportPersonalSpaceRequired'));
	};
	const report = await ensureDailyReport(accountId, currentReportDay());
	if (S.Auth.account?.id === accountId) {
		await U.Object.openRoute(report);
	};
};

export const getPastDailyReports = async (accountId: string): Promise<PastReport[]> => {
	verifyAccount(accountId);
	const storedId = Storage.getAccountKey(reportSpaceSetting, false, accountId);
	const spaces = U.Space.getList().filter(space => space.targetSpaceId && (
		space.spaceAccessType === I.SpaceAccessType.Personal || (
			space.spaceAccessType === I.SpaceAccessType.Private && (isReportSpace(space) || space.targetSpaceId === storedId) &&
			space.creator === U.Space.getParticipantId(space.targetSpaceId, accountId)
		)
	));
	const today = currentReportDay();
	const filters = U.Subscription.getBaseFilters({ filters: [
		{ relationKey: 'source', condition: I.FilterCondition.Like, value: reportSource },
	] });
	const batches = await Promise.all(spaces.map(async ({ targetSpaceId: spaceId }) => {
		const { records = [] } = await request<{ records: { id: string; layout: I.ObjectLayout; source?: string }[] }>(receive =>
			C.ObjectSearch(spaceId, filters, [], [ 'id', 'layout', 'source' ], '', 0, 0, receive),
		);
		return records.flatMap(({ id, layout = I.ObjectLayout.Page, source }) => {
			const day = source?.startsWith(reportSource) ? source.slice(reportSource.length) : '';
			return id && /^\d{4}-\d{2}-\d{2}$/.test(day) && day < today ? [{ id, spaceId, layout, day }] : [];
		});
	}));
	verifyAccount(accountId);
	return batches.flat().sort((a, b) => b.day.localeCompare(a.day));
};

export const startDailyReportSchedule = (history: History) => {
	let completed = '';
	let running = false;
	const check = async () => {
		const accountId = S.Auth.account?.id;
		const currentSpace = U.Space.getSpaceviewBySpaceId(S.Common.space);
		if (!accountId || !currentSpace?.isLocalOk || !history.location.pathname.startsWith('/main/')) {
			return;
		};
		const day = currentReportDay();
		const key = `${accountId}:${day}`;
		if (running || completed === key) {
			return;
		};
		running = true;
		try {
			await ensureDailyReport(accountId, day);
			completed = key;
		} catch {
			// A channel may still be loading. The next check or an explicit click retries it.
		} finally {
			running = false;
		};
	};
	const unlisten = history.listen(() => void check());
	const dispose = reaction(
		() => [ S.Auth.account?.id, S.Common.space, U.Space.getSpaceviewBySpaceId(S.Common.space)?.isLocalOk ],
		() => void check(),
		{ equals: comparer.structural },
	);
	const timer = window.setInterval(() => void check(), 60_000);
	return () => {
		unlisten();
		dispose();
		window.clearInterval(timer);
	};
};
