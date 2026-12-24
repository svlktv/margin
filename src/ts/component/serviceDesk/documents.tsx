import React, { useEffect, useId, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Loader, Icon, ObjectName } from 'Component';
import * as I from 'Interface';
import { getObjectLink, hostedDocumentLink } from 'Lib/objectLink';
import { deskLibrary } from 'Lib/serviceDesk';
import { isReportSpace } from 'Lib/reportSpace';
import type { DeskDocument } from 'Lib/serviceDeskProtocol';

const isDocument = (object: any) => object && U.Object.getPageLayouts().includes(object.layout)
	&& !object.isDeleted && !object.isArchived
	&& !String(object.source || '').startsWith('urn:margin:daily-report:');

const readableSpace = (space: any) => {
	if (!space?.targetSpaceId || !space.isAccountActive || !space.isLocalOk || isReportSpace(space)) return false;
	if (space.targetSpaceId === S.Auth.account?.info.techSpaceId) return false;
	if (space.isPrivate) return true;
	const member = U.Space.getMyParticipant(space.targetSpaceId);
	return !!member?.isActive && (member.isOwner || member.isAdmin || member.isWriter || member.isReader);
};

const documentIcon = (layout: I.ObjectLayout) => {
	switch (layout) {
		case I.ObjectLayout.Task: return 'type/checkbox';
		case I.ObjectLayout.Bookmark: return 'type/bookmark';
		case I.ObjectLayout.Human: return 'type/person';
		case I.ObjectLayout.Note: return 'type/clipboard';
		default: return 'type/document-text';
	};
};

type LinkProps = { document: DeskDocument; inline?: boolean };

export const DeskDocumentLink = observer(({ document, inline }: LinkProps) => {
	const { id, spaceId } = document;
	const space = U.Space.getSpaceviewBySpaceId(spaceId);
	const canLookUp = readableSpace(space);
	const instance = useId();
	const subId = [ 'deskDocument', instance, S.Auth.account?.id, spaceId, id ].join('/');
	const [ loaded, setLoaded ] = useState('');
	useEffect(() => {
		if (!canLookUp) return;
		let active = true;
		U.Subscription.subscribe({
			subId, spaceId, limit: 1, noDeps: true,
			keys: [ ...J.Relation.default, 'source', 'spaceId' ],
			filters: [ { relationKey: 'id', condition: I.FilterCondition.Equal, value: id } ],
		}, () => {
			if (active) setLoaded(subId);
		});
		return () => {
			active = false;
			U.Subscription.destroyList([ subId ], true);
		};
	}, [ subId, canLookUp ]);

	const loading = canLookUp && (loaded !== subId);
	const object = canLookUp && !loading && S.Record.getRecords(subId)[0];
	const available = isDocument(object) && (object.id === id) && (object.spaceId === spaceId);
	const open = () => {
		if (!available) return;
		if (document.spaceId === S.Common.space) U.Object.openPopup({ ...object, spaceId: document.spaceId });
		else U.Object.openRoute({ ...object, spaceId: document.spaceId });
	};
	if (inline) {
		const title = available ? U.Object.name(object) : translate(loading ? 'marginDeskLoadingDocument' : 'marginDeskDocumentUnavailable');
		return (
			<button className="deskDocumentLink" type="button" aria-label={title} data-title={title} contentEditable={false}
				onMouseDown={event => event.preventDefault()} onClick={open} disabled={!available}>
				{loading ? <Loader /> : <Icon name={available ? documentIcon(object.layout) : 'common/lock'} size={16} />}
			</button>
		);
	};
	return (
		<span className="deskDocument">
			<button className="deskDocumentLink" type="button" onClick={open} disabled={!available}>
				{loading ? <Loader /> : available ? <><Icon name={documentIcon(object.layout)} size={16} /><ObjectName object={object} /></>
					: <><Icon name="common/lock" />{translate('marginDeskDocumentUnavailable')}</>}
			</button>

		</span>
	);
});

export const deskSpaces = () => U.Space.getList().filter(readableSpace);

export function chooseDeskDocument (element: HTMLElement, onSelect: (document: DeskDocument) => void) {
	const library = deskLibrary();
	const spaces = deskSpaces().sort((a, b) => Number(b.targetSpaceId === library) - Number(a.targetSpaceId === library));
	const open = (spaceId: string) => S.Menu.open('searchObject', {
		element,
		vertical: I.MenuDirection.Top,
		data: {
			spaceId,
			canAdd: false,
			keys: [ ...J.Relation.default, 'source', 'spaceId' ],
			filters: [
				{ relationKey: 'resolvedLayout', condition: I.FilterCondition.In, value: U.Object.getPageLayouts() },
			],
			onSelect: (object: any) => {
				if (element.isConnected && readableSpace(U.Space.getSpaceviewBySpaceId(spaceId)) && isDocument(object) && (object.spaceId === spaceId)) {
					onSelect({ id: object.id, spaceId });
				};
			},
		},
	});

	if (spaces.length === 1) {
		open(spaces[0].targetSpaceId);
	} else if (spaces.length) {
		S.Menu.open('select', {
			element,
			vertical: I.MenuDirection.Top,
			data: {
				withFilter: true,
				placeholder: translate('marginDeskChooseSpace'),
				options: spaces.map(space => ({ id: space.targetSpaceId, name: space.name || translate('defaultNameSpace') })),
				onSelect: (_, option) => window.setTimeout(() => {
					if (element.isConnected) open(option.id);
				}, 0),
			},
		});
	} else {
		Preview.toastShow({ text: translate('marginDeskNoDocumentSpace') });
	};
}

export const DeskText = ({ text }: { text: string }) => (
	<span className="deskText">
		{text.split(/((?:https?|anytype):\/\/[^\s<>"']+)/i).map((part, index) => {
			if (index % 2 === 0) return part;
			const link = part.replace(/[.,!?;:]+$/, '');
			const route = hostedDocumentLink(link, window.location.origin) || getObjectLink(link);
			if (route) {
				const { target, spaceId, messageId } = U.Common.getLinkParamFromUrl(route);
				if (target && spaceId && !messageId) {
					return <React.Fragment key={index}><DeskDocumentLink document={{ id: target, spaceId }} />{part.slice(link.length)}</React.Fragment>;
				};
			};
			if (link.startsWith('anytype:')) return part;
			return <React.Fragment key={index}><a href={link} onClick={event => {
				event.preventDefault();
				Action.openUrl(link);
			}}>{link}</a>{part.slice(link.length)}</React.Fragment>;
		})}
	</span>
);
