import React, { forwardRef, useRef, useEffect, useState } from 'react';
import { Button, Footer, GraphProvider, GraphTimeline, Header, Label, Loader } from 'Component';
import * as I from 'Interface';

type GraphState =
	| { status: 'loading' | 'error' }
	| { status: 'loaded'; data: ReturnType<typeof U.Data.getGraphData>; visibleCount: number | null };

const PageMainGraph = forwardRef<I.PageRef, I.PageComponent>((props, ref) => {

	const { isPopup } = props;
	const { space } = S.Common;
	const routeRootId = keyboard.getRootId(isPopup) || J.Constant.blankId;
	const [ rootId, setRootId ] = useState(routeRootId);
	const [ graph, setGraph ] = useState<GraphState>({ status: 'loading' });
	const nodeRef = useRef<HTMLDivElement>(null);
	const graphRef = useRef(null);
	const request = useRef(0);
	const key = J.Constant.graphId.global;
	const data = graph.status === 'loaded' ? graph.data : null;
	const hasGraph = Boolean(data?.nodes.some(node => !U.Object.isTypeLayout(node.layout) && !U.Object.isParticipantLayout(node.layout)));
	const loading = graph.status === 'loading' || (graph.status === 'loaded' && hasGraph && graph.visibleCount === null);
	const filtered = graph.status === 'loaded' && hasGraph && graph.visibleCount === 0;
	const tabs = U.Menu.getGraphTabs().filter(tab => rootId !== J.Constant.blankId || tab.id === 'graph');

	const load = () => {
		const current = ++request.current;
		setGraph({ status: 'loading' });
		const settings = S.Common.getGraph(key);

		C.ObjectGraph(space, U.Data.getGraphFilters(), 0, [], J.Relation.graph, '', [], settings.typeEdges, (message: any) => {
			if (current !== request.current || S.Common.space !== space) return;
			setGraph(message.error.code
				? { status: 'error' }
				: { status: 'loaded', data: U.Data.getGraphData(message), visibleCount: null });
		});
	};

	const resize = () => {
		const container = U.Dom.getScrollContainer(isPopup);
		const node = nodeRef.current;
		const wrapper = U.Dom.select('.wrapper', node);
		const header = U.Dom.select('#header', node);
		const height = (container?.clientHeight || 0) - (header?.clientHeight || 0);

		if (wrapper) U.Dom.css(wrapper, { height: `${height}px` });
		if (isPopup) {
			const element = U.Dom.select('#popupPage .content');
			if (element) U.Dom.css(element, { minHeight: 'unset', height: '100%' });
		};
		graphRef.current?.resize();
	};

	const onTab = (id: string) => {
		if (id === 'graph') return;
		const tab = tabs.find(it => it.id === id);
		if (tab) U.Object.openAuto({ id: rootId, layout: tab.layout });
	};

	const showAll = () => {
		S.Common.graphSet(key, { link: true, relation: true, orphan: true, local: false, filterTypes: [] });
	};

	useEffect(() => {
		const events: [ string, (event: any) => void ][] = [
			['updateGraphRoot', e => setRootId(e.detail?.id || J.Constant.blankId)],
			['updateGraphData', load],
			['resize', resize],
			['sidebarResize', resize],
		];
		U.Dom.addEvents(window, events);
		setRootId(routeRootId);
		sidebar.rightPanelClose(isPopup, false);
		load();

		return () => {
			request.current++;
			U.Dom.removeEvents(window, events);
		};
	}, [ space, routeRootId, isPopup ]);

	useEffect(() => {
		resize();
		if (hasGraph) graphRef.current?.init();
	}, [ data ]);

	let feedback = null;
	if (loading) {
		feedback = <div className="graphStatus" role="status" aria-label={translate('marginGraphLoading')}><Loader /></div>;
	} else if (graph.status === 'error') {
		feedback = (
			<div className="graphStatus" role="status">
				<Label text={translate('marginGraphError')} />
				<Button size={28} color="blank" text={translate('commonRetry')} onClick={load} />
			</div>
		);
	} else if (filtered || !hasGraph) {
		feedback = (
			<div className="graphStatus" role="status">
				<Label text={translate(filtered ? 'marginGraphFiltered' : 'marginGraphEmpty')} />
				{filtered ? <Button size={28} color="blank" text={translate('marginGraphShowAll')} onClick={showAll} /> : null}
			</div>
		);
	};

	return (
		<div ref={nodeRef} className="body">
			<Header
				{...props}
				component="mainGraph"
				rootId={rootId}
				tabs={tabs}
				tab="graph"
				onTab={onTab}
				layout={I.ObjectLayout.Graph}
			/>
			<div className="wrapper" aria-busy={loading}>
				{hasGraph ? (
					<GraphProvider
						{...props}
						ref={graphRef}
						id="global"
						rootId={rootId}
						data={data}
						storageKey={key}
						onVisibleNodes={count => setGraph(current => current.status === 'loaded'
							? { ...current, visibleCount: count }
							: current)}
						onRenderError={() => setGraph({ status: 'error' })}
					/>
				) : null}
				{hasGraph && !loading && !filtered ? <GraphTimeline id="global" graphRef={graphRef} storageKey={key} /> : null}
				{feedback}
			</div>
			<Footer component="mainObject" />
		</div>
	);

});

export default PageMainGraph;
