import React, { useEffect, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Loader, Icon, IconObject, ObjectName } from 'Component';
import * as I from 'Interface';
import { getObjectLink, hostedDocumentLink } from 'Lib/objectLink';
import { deskLibrary } from 'Lib/serviceDesk';
import { isReportSpace } from 'Lib/reportSpace';
import type { DeskDocument } from 'Lib/serviceDeskProtocol';

const isDocument = (object: any) => object && U.Object.getPageLayouts().includes(object.layout)
	&& !object.isDeleted && !object.isArchived
	&& !String(object.source || '').startsWith('urn:margin:daily-report:');

export const DeskDocumentLink = observer(({ document, onRemove }: { document: DeskDocument; onRemove?: () => void }) => {
	const [ object, setObject ] = useState<any>(undefined);
	const space = U.Space.getSpaceviewBySpaceId(document.spaceId);
	const canLookUp = !!space?.isLocalOk && !space.isAccountDeleted && !space.isAccountRemoving && !isReportSpace(space);
	useEffect(() => {
		setObject(undefined);
		if (!canLookUp) return;
		let active = true;
		U.Object.getById(document.id, { spaceId: document.spaceId, keys: [ 'source' ] }, value => {
			if (active) setObject(isDocument(value) ? value : null);
		});
		return () => { active = false; };
	}, [ document.id, document.spaceId, canLookUp ]);

	const available = canLookUp && object;
	const open = () => {
		if (!available) return;
		if (document.spaceId === S.Common.space) U.Object.openPopup({ ...object, spaceId: document.spaceId });
		else U.Object.openRoute({ ...object, spaceId: document.spaceId });
	};
	return (
		<span className="deskDocument">
			<button className="deskDocumentLink" type="button" onClick={open} disabled={!available}>
				{canLookUp && (object === undefined) ? <Loader /> : available ? <><IconObject object={object} size={16} /><ObjectName object={object} /></>
					: <><Icon name="common/lock" />{translate('marginDeskDocumentUnavailable')}</>}
			</button>
			{onRemove ? <button type="button" className="deskIconButton" aria-label={translate('marginDeskRemoveDocument')} onClick={onRemove}><Icon name="common/close" /></button> : null}
		</span>
	);
});

export const deskSpaces = () => U.Space.getList().filter(space => space.targetSpaceId && space.isLocalOk
	&& !space.isAccountDeleted && !space.isAccountRemoving && !isReportSpace(space)
	&& space.isShared && !space.isOneToOne);

export function chooseDeskDocument (element: HTMLElement, onSelect: (document: DeskDocument) => void) {
	const library = deskLibrary();
	const spaces = deskSpaces().filter(space => !library || (space.targetSpaceId === library));
	const open = (spaceId: string) => S.Menu.open('searchObject', {
		element,
		vertical: I.MenuDirection.Top,
		data: {
			spaceId,
			canAdd: false,
			keys: [ ...J.Relation.default, 'source' ],
			filters: [
				{ relationKey: 'resolvedLayout', condition: I.FilterCondition.In, value: U.Object.getPageLayouts() },
			],
			onSelect: (object: any) => {
				if (isDocument(object)) onSelect({ id: object.id, spaceId });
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
				options: spaces.map(space => ({ id: space.targetSpaceId, name: space.name })),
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
