import JSZip from 'jszip';
import { openGraph } from './database';
import { convertGraph } from './convert';
import { uploadHostedFile } from '../web/hosted';
import { ImportMode, ImportType } from '../../interface/common';

export async function inspectLogseq (file: File, labels: Parameters<typeof convertGraph>[1]) {
	const graph = await openGraph(await file.arrayBuffer());
	const result = convertGraph(graph, labels);
	if (!result.stats.pages && !result.stats.blocks && !result.stats.types) throw new Error('Empty Logseq graph');
	return result;
}

export async function importLogseq (spaceId: string, result: ReturnType<typeof convertGraph>) {
	const archive = new JSZip();
	for (const [ id, document ] of result.docs) archive.file(`${encodeURIComponent(id)}.pb.json`, JSON.stringify(document));
	const contents = await archive.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
	const path = await uploadHostedFile(new File([contents], 'Logseq.zip', { type: 'application/zip' }));
	await new Promise<void>((resolve, reject) => {
		C.ObjectImport(spaceId, { paths: [path], title: 'Logseq' }, [], true, ImportType.Protobuf, ImportMode.AllOrNothing,
			false, false, false, false, message => message.error.code ? reject(new Error(message.error.description)) : resolve());
	});
}
