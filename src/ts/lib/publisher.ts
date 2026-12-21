import { publisherConnection, requestPublisher, type PublisherCommand, type PublisherConnection } from './publisherProtocol';
import { translate } from './translate';
import { desktopBuild } from './web/hosted';

const webConnections = new Map<string, PublisherConnection>();
const usesBrowserTransport = () => window.isWebVersion && !desktopBuild;

const getAccount = () => {
	const accountId = S.Auth.account?.id;
	if (!accountId) throw new Error(translate('marginPublishConnectError'));
	return accountId;
};

export const publisherError = (status: number) => {
	const key = {
		401: 'marginPublishTokenError',
		409: 'marginPublishChanged',
		413: 'marginPublishSizeError',
	}[status] || 'marginPublishRequestError';
	return translate(key);
};

export const connectPublisher = async (address: string, token: string): Promise<string> => {
	const accountId = getAccount();
	let connection: PublisherConnection;
	try {
		connection = publisherConnection(address, token);
	} catch {
		throw new Error(translate('marginPublishConnectError'));
	};
	const result = await (usesBrowserTransport() ? requestPublisher(connection, { type: 'list' }) :
		Renderer.send('marginPublisherConnect', accountId, connection.origin, connection.token))
		.catch(() => { throw new Error(translate('marginPublishRequestError')); });
	if (result?.status !== 200) throw new Error(publisherError(result?.status));
	if (usesBrowserTransport()) webConnections.set(accountId, connection);
	return connection.origin;
};

export const getPublisherOrigin = async (): Promise<string> => {
	const accountId = getAccount();
	return usesBrowserTransport() ? (webConnections.get(accountId)?.origin || '') :
		(await Renderer.send('marginPublisherOrigin', accountId) || '');
};

export const callPublisher = async (command: PublisherCommand): ReturnType<typeof requestPublisher> => {
	const accountId = getAccount();
	if (!usesBrowserTransport()) return await Renderer.send('marginPublisherRequest', accountId, command) || { status: 503 };
	const connection = webConnections.get(accountId);
	return connection ? await requestPublisher(connection, command) : { status: 401 };
};
