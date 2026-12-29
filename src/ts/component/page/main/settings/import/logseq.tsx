import React, { useRef, useState } from 'react';
import { Error, Label, Title } from 'Component';

const PageImportLogseq = () => {
	const input = useRef<HTMLInputElement>(null);
	const [ preview, setPreview ] = useState<Awaited<ReturnType<typeof import('Lib/logseq/import').inspectLogseq>>>();
	const [ error, setError ] = useState('');
	const [ result, setResult ] = useState('');
	const [ busy, setBusy ] = useState(false);
	const targetId = U.Space.getImportTargetId();
	const target = U.Space.getSpaceviewBySpaceId(targetId) || U.Space.getSpaceview();

	const inspect = async (file: File) => {
		setBusy(true);
		setError('');
		setResult('');
		setPreview(undefined);
		try {
			const { inspectLogseq } = await import('Lib/logseq/import');
			setPreview(await inspectLogseq(file, {
				tags: translate('marginLogseqTags'), links: translate('marginLogseqLinks'), directLinks: translate('marginLogseqDirectLinks'), imported: 'Logseq',
				journal: translate('marginLogseqJournal'), date: translate('marginLogseqJournalDate'), journalType: translate('marginLogseqJournal'),
				missingFile: translate('marginLogseqMissingFile'), queries: translate('marginLogseqViews'),
				unresolvedQuery: translate('marginLogseqManualQuery'), status: translate('marginLogseqStatus'),
			}));
		} catch {
			setError(translate('marginLogseqReadError'));
		} finally {
			setBusy(false);
		}
	};

	const repair = async () => {
		if (busy || !preview || !targetId) return;
		setBusy(true);
		setError('');
		setResult('');
		try {
			const { repairLogseqViews } = await import('Lib/logseq/repair');
			const stats = await repairLogseqViews(targetId, preview);
			setResult(U.String.sprintf(translate('marginLogseqRepairResult'), stats.repaired, stats.already, stats.skipped));
		} catch (error) {
			const { RepairBusy, RepairMismatch } = await import('Lib/logseq/repair');
			setError(translate(error instanceof RepairBusy ? 'marginLogseqRepairBusy'
				: error instanceof RepairMismatch ? 'marginLogseqRepairMismatch' : 'marginLogseqRepairFailed'));
		} finally {
			setBusy(false);
		}
	};

	const run = async () => {
		if (busy || !preview || !targetId) return;
		setBusy(true);
		setError('');
		setResult('');
		try {
			const { importLogseq } = await import('Lib/logseq/import');
			await importLogseq(targetId, preview);
			setPreview(undefined);
			Preview.toastShow({ text: translate('toastImportStart') });
			U.Space.openImportTarget(targetId);
		} catch {
			setError(translate('marginLogseqImportError'));
		} finally {
			setBusy(false);
		}
	};

	const stats = preview?.stats;
	return <>
		<Title text="Logseq" />
		<div className="sections">
			<div className="section">
				<Label className="description" text={translate('marginLogseqImportDescription')} />
				<Label text={`${translate('popupSettingsImportTarget')} ${target?.name || ''}`} />
				<input ref={input} hidden type="file" accept=".sqlite,.db,.sqlite3" onChange={event => {
					const file = event.currentTarget.files?.[0];
					event.currentTarget.value = '';
					if (file) void inspect(file);
				}} />
				<button className="button blank size40" type="button" disabled={busy} onClick={() => input.current?.click()}>{translate('marginLogseqChoose')}</button>
			</div>
			{stats && <div className="section">
				<Label text={U.String.sprintf(translate('marginLogseqCounts'), stats.pages, stats.journals, stats.types, stats.tasks)} />
				<Label text={U.String.sprintf(translate('marginLogseqQueryCounts'), stats.queries + stats.views, stats.unsupportedQueries + stats.unsupportedViews)} />
				{!!stats.files && <Label text={U.String.sprintf(translate('marginLogseqFileCount'), stats.files)} />}
				{!!stats.unresolvedReferences && <Label text={U.String.sprintf(translate('marginLogseqUnresolvedLinks'), stats.unresolvedReferences)} />}
				<button className="button accent size40" type="button" disabled={busy || !targetId} onClick={run}>{translate('marginLogseqFullImport')}</button>
			</div>}
			{stats && <div className="section">
				<Title text={translate('marginLogseqRepairTitle')} />
				<Label className="description" text={translate('marginLogseqRepairDescription')} />
				<button className="button blank size40" type="button" disabled={busy || !targetId} onClick={repair}>{translate('marginLogseqRepairButton')}</button>
				{result && <div role="status">{result}</div>}
			</div>}
			<Error text={error} />
		</div>
	</>;
};

export default PageImportLogseq;
