import { useEffect } from 'react';
import * as I from 'Interface';
import { requestTeamDesk } from './serviceDeskProtocol';
import { hostedWeb, teamProfile, teamServer } from './web/hosted';

interface SpaceInvite {
	spaceId: string;
	inviteCid: string;
	inviteKey: string;
}

interface TeamSpace {
	owner: boolean;
	canPublish?: boolean;
	managed?: string[];
	additional?: SpaceInvite[];
	space?: SpaceInvite;
}

const endpoint = '/common-space';
const storageKey = (accountId: string) => 'margin-common-space:' + accountId;
const additionalKey = (accountId: string) => storageKey(accountId) + ':additional';
export const isPrimarySpace = (spaceId: string) => hostedWeb && !!spaceId && (localStorage.getItem(storageKey(S.Auth.account?.id)) === spaceId);
export const isCommonSpace = (spaceId: string) => isPrimarySpace(spaceId) ||
	(hostedWeb && !!spaceId && (localStorage.getItem(additionalKey(S.Auth.account?.id)) || '').split(',').includes(spaceId));

function command (accountId: string, send: (callback: (message: any) => void) => void): Promise<any> {
	return new Promise((resolve, reject) => {
		if (S.Auth.account?.id !== accountId) return reject(new Error('account'));
		send(message => {
			if (message.error.code || (S.Auth.account?.id !== accountId)) return reject(new Error('space'));
			resolve(message);
		});
	});
}

async function prepareSpace (accountId: string, space?: SpaceInvite, name?: string) {
	const key = name ? storageKey(accountId) + ':pending:' + name : storageKey(accountId);
	let spaceId = space?.spaceId || localStorage.getItem(key);
	if (!spaceId) {
		const details = {
			name: name || translate('marginCommonSpace'),
			iconOption: 1,
			spaceAccessType: I.SpaceAccessType.Private,
			homepage: I.HomePredefinedId.Widget,
		};
		const created = await command(accountId, done => C.WorkspaceCreate(details, I.Usecase.DataSpace, done));
		spaceId = created.objectId;
		// Resume provisioning this space if sharing or registration is interrupted.
		if (spaceId) localStorage.setItem(key, spaceId);
	};
	if (!spaceId) throw new Error('space');
	return { key, spaceId };
}

async function provision (accountId: string, spaceId: string, path: string, space?: SpaceInvite) {
	const view = U.Space.getSpaceviewBySpaceId(spaceId);
	if (!space && !view?.isShared) {
		await command(accountId, done => C.SpaceMakeShareable(spaceId, done));
	};
	const current = await command(accountId, done => C.SpaceInviteGetCurrent(spaceId, done)).catch(() => null);
	const automatic = (current?.inviteType === I.InviteType.WithoutApprove) && (current.permissions === I.ParticipantPermissions.Reader);
	const { inviteCid, inviteKey } = automatic ? current : await command(accountId, done =>
		C.SpaceInviteGenerate(spaceId, I.InviteType.WithoutApprove, I.ParticipantPermissions.Reader, false, done));
	if (!inviteCid || !inviteKey) throw new Error('invite');
	if (space && (space.inviteCid === inviteCid) && (space.inviteKey === inviteKey)) return;
	const result = await requestTeamDesk(accountId, { path, method: 'POST', body: { spaceId, inviteCid, inviteKey } });
	if (result.status !== 200) throw new Error('registration');
}

async function join (accountId: string, { spaceId, inviteCid, inviteKey }: SpaceInvite) {
	const view = U.Space.getSpaceviewBySpaceId(spaceId);
	if (view?.isAccountActive || view?.isAccountJoining || view?.isAccountLoading) return;
	const network = S.Auth.account.info.networkId;
	await command(accountId, done => C.SpaceJoin(network, spaceId, inviteCid, inviteKey, done));
}

export async function registry (accountId: string) {
	const { data } = await requestTeamDesk<TeamSpace>(accountId, { path: endpoint });
	if (!data || (S.Auth.account?.id !== accountId)) throw new Error('registry');
	if (data.space) localStorage.setItem(storageKey(accountId), data.space.spaceId);
	localStorage.setItem(additionalKey(accountId), (data.additional || []).map(item => item.spaceId).join(','));
	return data;
}

async function reconcile (accountId: string) {
	const { owner, space, additional = [] } = await registry(accountId);
	if (owner) {
		const { spaceId } = await prepareSpace(accountId, space);
		await provision(accountId, spaceId, endpoint, space);
	};
	for (const invite of [ owner ? undefined : space, ...additional ]) {
		if (invite) await join(accountId, invite).catch(() => {});
	};
}

export async function publishExisting (accountId: string, spaceId: string, permission: I.ParticipantPermissions) {
	const data = await registry(accountId);
	if (!data.canPublish || !data.space || isCommonSpace(spaceId) || !U.Space.isMyOwner(spaceId)) throw new Error('owner');
	if (!U.Space.getSpaceviewBySpaceId(spaceId)?.isShared) {
		await command(accountId, done => C.SpaceMakeShareable(spaceId, done));
	};
	const { inviteCid, inviteKey } = await command(accountId, done =>
		C.SpaceInviteGenerate(spaceId, I.InviteType.WithoutApprove, permission, false, done));
	const result = await requestTeamDesk(accountId, {
		path: '/common-spaces', method: 'POST', body: { spaceId, inviteCid, inviteKey },
	});
	if (result.status !== 200) {
		const latest = await registry(accountId);
		if (latest.additional?.some(item => (item.spaceId === spaceId) && (item.inviteCid === inviteCid))) return latest;
		await command(accountId, done => C.SpaceInviteRevoke(spaceId, done));
		throw new Error('registration');
	};
	return registry(accountId);
}

export async function transferPublication (accountId: string, spaceId: string, newOwnerProfile: string) {
	if (!isCommonSpace(spaceId)) return;
	const data = await registry(accountId);
	const invite = data.additional?.find(item => item.spaceId === spaceId);
	if (!invite) return;
	const result = await requestTeamDesk(accountId, {
		path: '/common-spaces', method: 'PATCH', body: { spaceId, inviteCid: invite.inviteCid, newOwnerProfile },
	});
	if (result.status !== 200) throw new Error('transfer');
}

export async function unpublish (accountId: string, spaceId: string) {
	const data = await registry(accountId);
	const invite = data.additional?.find(item => item.spaceId === spaceId);
	if (!invite || (!data.owner && !data.managed?.includes(spaceId))) throw new Error('owner');
	if (U.Space.isMyOwner(spaceId)) {
		const current = await command(accountId, done => C.SpaceInviteGetCurrent(spaceId, done)).catch(() => null);
		if (current && (!current.inviteCid || (current.inviteCid === invite.inviteCid))) await command(accountId, done => C.SpaceInviteRevoke(spaceId, done, true));
	};
	const result = await requestTeamDesk(accountId, {
		path: '/common-spaces', method: 'PATCH', body: { spaceId, inviteCid: invite.inviteCid },
	});
	if (result.status !== 200) throw new Error('registration');
	return registry(accountId);
}

export async function createTeamSpace (accountId: string, name: string) {
	const create = async () => {
		const data = await registry(accountId);
		if (!data.canPublish || !data.space) throw new Error('owner');
		const { key, spaceId } = await prepareSpace(accountId, undefined, name);
		// A missed initial push can take 20 seconds to sync. Allow two sync
		// cycles and retry only publication, preserving the ID across reloads.
		const delays = [ 0, 500, 1500, 3000, ...Array(8).fill(5000) ];
		for (const delay of delays) {
			if (delay) await new Promise(resolve => setTimeout(resolve, delay));
			if (S.Auth.account?.id !== accountId) throw new Error('account');
			try {
				const current = await registry(accountId);
				const published = current.additional?.some(item => item.spaceId === spaceId);
				if (!published) await provision(accountId, spaceId, '/common-spaces');
				const updated = published ? current : await registry(accountId);
				if (updated.additional?.some(item => item.spaceId === spaceId)) {
					localStorage.removeItem(key);
					return updated;
				};
			} catch {
				// Recheck the registry before retrying in case the response was lost.
			};
		};
		throw new Error('registration');
	};
	return navigator.locks ? navigator.locks.request(storageKey(accountId), create) : create();
}

export async function teamPermission (accountId: string, spaceId: string, value?: I.ParticipantPermissions) {
	const current = () => command(accountId, done => C.SpaceInviteGetCurrent(spaceId, done));
	let invite = await current();
	if (value === undefined) return invite.permissions as I.ParticipantPermissions;

	const data = await registry(accountId);
	const shared = data.additional?.find(item => item.spaceId === spaceId);
	if (!shared || !data.managed?.includes(spaceId) || !U.Space.isMyOwner(spaceId)) throw new Error('owner');

	// A private invite belongs to the former owner's vault. Replace it after transfer.
	if (!invite.inviteCid) {
		invite = await command(accountId, done =>
			C.SpaceInviteGenerate(spaceId, I.InviteType.WithoutApprove, value, false, done, true));
	};
	if (invite.permissions !== value) {
		await command(accountId, done => C.SpaceInviteChange(spaceId, value, done));
		invite = await current();
	};
	if (invite.inviteCid !== shared.inviteCid) {
		const { inviteCid, inviteKey } = invite;
		const result = await requestTeamDesk(accountId, {
			path: '/common-spaces', method: 'POST', body: { spaceId, inviteCid, inviteKey },
		});
		if (result.status !== 200) throw new Error('registration');
	};
	return invite.permissions as I.ParticipantPermissions;
}

export function useCommonSpace (accountId: string) {
	useEffect(() => {
		if (!hostedWeb || !accountId) return;
		let pending = false;
		const check = async () => {
			if (pending || !S.Common.space || (S.Auth.account?.id !== accountId)) return;
			pending = true;
			try {
				if (teamServer) {
					const { profile } = await teamProfile();
					if (profile !== accountId) return;
				};
				if (navigator.locks) {
					await navigator.locks.request(storageKey(accountId), () => reconcile(accountId));
				} else {
					await reconcile(accountId);
				};
			} catch {
				// Retry on reconnect. Invite material must never go to the console.
			} finally {
				pending = false;
			};
		};
		// Hidden editors still renew the worker lease (minimum idle timeout 30s).
		const schedule = () => window.setInterval(check, document.hidden ? 18000 : 6000);
		let timer = schedule();
		const onVisibility = () => {
			window.clearInterval(timer);
			timer = schedule();
			if (!document.hidden) void check();
		};
		void check();
		document.addEventListener('visibilitychange', onVisibility);
		window.addEventListener('online', check);
		window.addEventListener('focus', check);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisibility);
			window.removeEventListener('online', check);
			window.removeEventListener('focus', check);
		};
	}, [ accountId ]);
}
