import { useEffect } from 'react';
import * as I from 'Interface';
import { requestTeamDesk } from './serviceDeskProtocol';
import { hostedWeb } from './web/hosted';

interface SpaceInvite {
	spaceId: string;
	inviteCid: string;
	inviteKey: string;
}

interface TeamSpace {
	owner: boolean;
	space?: SpaceInvite;
}

const endpoint = '/common-space';
const storageKey = (accountId: string) => 'margin-common-space:' + accountId;
export const isCommonSpace = (spaceId: string) => hostedWeb && !!spaceId && (localStorage.getItem(storageKey(S.Auth.account?.id)) === spaceId);

function command (accountId: string, send: (callback: (message: any) => void) => void): Promise<any> {
	return new Promise((resolve, reject) => {
		if (S.Auth.account?.id !== accountId) return reject(new Error('account'));
		send(message => {
			if (message.error.code || (S.Auth.account?.id !== accountId)) return reject(new Error('space'));
			resolve(message);
		});
	});
}

async function provision (accountId: string, space?: SpaceInvite) {
	const key = storageKey(accountId);
	let spaceId = space?.spaceId || localStorage.getItem(key);
	if (!spaceId) {
		const details = {
			name: translate('marginCommonSpace'),
			iconOption: 1,
			spaceAccessType: I.SpaceAccessType.Private,
			homepage: I.HomePredefinedId.Widget,
		};
		const created = await command(accountId, done => C.WorkspaceCreate(details, I.Usecase.DataSpace, done));
		spaceId = created.objectId;
		// Resume provisioning this space if sharing or registration is interrupted.
		localStorage.setItem(key, spaceId);
	};
	const view = U.Space.getSpaceviewBySpaceId(spaceId);
	if (!space && !view?.isShared) {
		await command(accountId, done => C.SpaceMakeShareable(spaceId, done));
	};
	const current = await command(accountId, done => C.SpaceInviteGetCurrent(spaceId, done)).catch(() => null);
	const automatic = (current?.inviteType === I.InviteType.WithoutApprove) && (current.permissions === I.ParticipantPermissions.Reader);
	const { inviteCid, inviteKey } = automatic ? current : await command(accountId, done =>
		C.SpaceInviteGenerate(spaceId, I.InviteType.WithoutApprove, I.ParticipantPermissions.Reader, false, done));
	if ((space?.inviteCid === inviteCid) && (space?.inviteKey === inviteKey)) return;
	const result = await requestTeamDesk(accountId, { path: endpoint, method: 'POST', body: { spaceId, inviteCid, inviteKey } });
	if (result.status !== 200) throw new Error('registration');
}

async function reconcile (accountId: string) {
	const { data } = await requestTeamDesk<TeamSpace>(accountId, { path: endpoint });
	if (!data || (S.Auth.account?.id !== accountId)) return;
	const { owner, space } = data;
	if (space) localStorage.setItem(storageKey(accountId), space.spaceId);
	if (owner) return provision(accountId, space);
	if (!space) return;
	const { spaceId, inviteCid, inviteKey } = space;
	const view = U.Space.getSpaceviewBySpaceId(spaceId);
	if (view?.isAccountActive || view?.isAccountJoining || view?.isAccountLoading) return;
	const network = S.Auth.account.info.networkId;
	await command(accountId, done => C.SpaceJoin(network, spaceId, inviteCid, inviteKey, done));
}

export function useCommonSpace (accountId: string) {
	useEffect(() => {
		if (!hostedWeb || !accountId) return;
		let pending = false;
		const check = async () => {
			if (pending || !S.Common.space || (S.Auth.account?.id !== accountId)) return;
			pending = true;
			try {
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
		void check();
		const timer = window.setInterval(check, 30000);
		window.addEventListener('online', check);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener('online', check);
		};
	}, [ accountId ]);
}
