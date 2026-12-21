import Storage from 'Lib/storage';

const reportSpaceMarker = 'urn:margin:reports:v1';
const reportSpaceSetting = 'marginReportSpaceId';

const isReportSpace = (space: { description?: string } | null | undefined) =>
	space?.description === reportSpaceMarker;

const hasReportAccess = (spaceId: string) => Boolean(spaceId) && (
	Storage.getAccountKey(reportSpaceSetting, false) === spaceId ||
	isReportSpace(U.Space.getSpaceviewBySpaceId(spaceId))
);

export { isReportSpace, hasReportAccess, reportSpaceMarker, reportSpaceSetting };
