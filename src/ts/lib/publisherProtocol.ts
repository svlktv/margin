export type PublisherConnection = { origin: string; token: string };

export type Publication = {
	id: string;
	revision: string;
	title: string;
	url: string;
	spaceId: string;
	objectId: string;
	updatedAt: number;
};

export type PublicationPage = { file: string; title: string; language: string; body: string };
type Target = { spaceId: string; objectId: string };
export type PublisherCommand = { type: 'list' } | (Target & (
	{ type: 'status' } |
	{ type: 'publish'; revision: string | null; pages: PublicationPage[] } |
	{ type: 'remove'; revision: string }
));

export const publisherKeyValid = (value: string) => typeof value === 'string' && /^[a-z\d_-][a-z\d_.-]{0,255}$/i.test(value);

export const publisherConnection = (address: string, token: string): PublisherConnection => {
	const url = new URL(address.trim());
	const local = [ 'localhost', '127.0.0.1', '[::1]' ].includes(url.hostname);
	if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
		throw new Error('Invalid publishing address');
	};
	token = token.trim();
	if (!/^[\da-f]{64}$/i.test(token)) throw new Error('Invalid publisher token');
	return { origin: url.origin, token };
};

const verifiedPublication = (connection: PublisherConnection, metadata: Publication) => {
	if (!/^[\da-f]{32}$/i.test(metadata?.id) || !/^[\da-f]{32}$/i.test(metadata?.revision) ||
		metadata.url !== `${connection.origin}/p/${metadata.id}/` || typeof metadata.title !== 'string' ||
		typeof metadata.updatedAt !== 'number' || !publisherKeyValid(metadata.spaceId) || !publisherKeyValid(metadata.objectId)) {
		throw new Error('Invalid publication response');
	};
	return metadata;
};

export const requestPublisher = async (connection: PublisherConnection, command: PublisherCommand, transport: typeof fetch = fetch) => {
	const base = publisherConnection(connection.origin, connection.token);
	let path = '/api/v1/publications';
	let method = 'GET';
	let payload: object;
	if (command.type !== 'list') {
		if (!publisherKeyValid(command.spaceId) || !publisherKeyValid(command.objectId)) throw new Error('Invalid publication target');
		path += `/${command.spaceId}/${command.objectId}`;
		switch (command.type) {
			case 'status': break;
			case 'publish':
				method = 'PUT';
				payload = { revision: command.revision, pages: command.pages };
				break;
			case 'remove':
				method = 'DELETE';
				payload = { revision: command.revision };
				break;
			default: throw new Error('Invalid publication operation');
		};
	};
	const headers = new Headers({ Authorization: `Bearer ${base.token}` });
	if (payload) headers.set('Content-Type', 'application/json');
	const response = await transport(`${base.origin}${path}`, {
		method, headers, body: payload ? JSON.stringify(payload) : undefined,
		redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(45_000),
	});
	const result: { status: number; publication?: Publication; publications?: Publication[] } = { status: response.status };
	if (!response.ok || response.status === 204) return result;
	const data = await response.json();
	if (command.type === 'list') {
		if (!Array.isArray(data)) throw new Error('Invalid publication list');
		result.publications = data.map(item => verifiedPublication(base, item));
	} else {
		result.publication = verifiedPublication(base, data);
	};
	return result;
};
