import {
  BaseEdge,
  Controls,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  ReactFlow,
  type ReactFlowInstance,
} from "@xyflow/react";
import { useEffect, useMemo, useRef } from "react";
import { useIsClient, useTheme } from "@/lib/theme";
import {
  EDGE_STYLE,
  type EdgeKind,
  type FlowEdge,
  type FlowLegend,
  type FlowTones,
  type FlowNode,
  type Placed,
  type Tone,
  placeByDagre,
} from "./flow-layout";
import { placeByPosition } from "./flow-points";
import { placeByRows } from "./flow-rows";

export interface FlowProps {
  nodes: FlowNode[];
  edges: FlowEdge[];
  direction?: "LR" | "TB";
  height?: number;
  legend?: FlowLegend;
  // What each node colour means, shown beside the edge legend.
  tones?: FlowTones;
}

// React Flow 13 reads a numeric padding as pixels.
const FIT = { padding: 24, maxZoom: 1.25 };

type ClusterNode = Node<{ label: string }, "cluster">;

function Cluster({ data }: NodeProps<ClusterNode>): React.ReactNode {
  return (
    <div className="h-full w-full rounded-lg border border-dashed border-fd-border bg-fd-muted/40 px-2 pt-1 text-left text-xs font-medium text-fd-muted-foreground">
      {data.label}
    </div>
  );
}

type BandNode = Node<{ label: string; gutter: number }, "band">;

// One row of a row layout: a tinted strip so the reader sees where each
// layer starts and ends, named in a gutter that boxes never reach.
function Band({ data }: NodeProps<BandNode>): React.ReactNode {
  return (
    <div className="rfc-band flex h-full w-full items-center rounded-lg">
      <span
        className="pr-2 pl-3 text-left text-[13px] leading-tight font-medium text-fd-muted-foreground"
        style={{ width: data.gutter }}
      >
        {data.label}
      </span>
    </div>
  );
}

type HexagonNode = Node<{ label: string }, "hexagon">;

// A flat-topped hexagon stretched to the node's box; the stroke keeps its
// width however far the box is stretched. The name sits at the bottom,
// away from arrows that come in from the top.
function Hexagon({ data }: NodeProps<HexagonNode>): React.ReactNode {
  return (
    <div className="relative h-full w-full">
      <svg
        className="rfc-hexagon absolute inset-0 h-full w-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <polygon
          points="0,50 25,0 75,0 100,50 75,100 25,100"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="absolute inset-x-0 bottom-3 text-center text-[13px] font-medium text-fd-muted-foreground">
        {data.label}
      </div>
    </div>
  );
}

type PathEdge = Edge<{ path: string }, "path">;

// Row layouts compute each path themselves, so the edge only draws it.
function Path({
  data,
  style,
  markerEnd,
}: EdgeProps<PathEdge>): React.ReactNode {
  return (
    <BaseEdge path={data?.path ?? ""} style={style} markerEnd={markerEnd} />
  );
}

const nodeTypes = { cluster: Cluster, band: Band, hexagon: Hexagon };
const edgeTypes = { path: Path };

const LEGEND_ORDER: EdgeKind[] = [
  "allowed",
  "documented",
  "violation",
  "cross",
];

const TONE_ORDER: Tone[] = ["foundation", "layer", "app", "hotspot"];

function EdgeKey({ kind }: { kind: EdgeKind }): React.ReactNode {
  const look = EDGE_STYLE[kind];
  return (
    <svg width="28" height="8" aria-hidden="true">
      <line
        x1="0"
        y1="4"
        x2="28"
        y2="4"
        stroke={look.stroke}
        strokeWidth={look.width}
        strokeDasharray={look.dash}
      />
    </svg>
  );
}

function ToneKey({ tone }: { tone: Tone }): React.ReactNode {
  const colour = `var(--rfc-tone-${tone})`;
  return (
    <span
      aria-hidden="true"
      className="inline-block h-3 w-4 rounded-sm border"
      style={{
        borderColor: colour,
        background: `color-mix(in oklab, ${colour} 20%, transparent)`,
      }}
    />
  );
}

function Legend({
  legend = {},
  tones = {},
}: {
  legend?: FlowLegend;
  tones?: FlowTones;
}): React.ReactNode {
  const item = "flex items-center gap-2";
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-1 border-b border-fd-border px-3 py-2 text-xs text-fd-muted-foreground">
      {LEGEND_ORDER.filter((kind) => legend[kind]).map((kind) => (
        <li key={kind} className={item}>
          <EdgeKey kind={kind} />
          {legend[kind]}
        </li>
      ))}
      {TONE_ORDER.filter((tone) => tones[tone]).map((tone) => (
        <li key={tone} className={item}>
          <ToneKey tone={tone} />
          {tones[tone]}
        </li>
      ))}
    </ul>
  );
}

// Refit when the column width changes (window resize, sidebar toggle);
// React Flow fits the view only once, on its first render.
function useFitOnResize(): {
  box: React.RefObject<HTMLDivElement | null>;
  onInit: (instance: ReactFlowInstance) => void;
} {
  const box = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance | null>(null);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      void flow.current?.fitView(FIT);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  return {
    box,
    onInit: (instance) => {
      flow.current = instance;
    },
  };
}

function place(
  nodes: FlowNode[],
  edges: FlowEdge[],
  direction: "LR" | "TB",
): Placed {
  if (nodes.some((n) => n.row)) return placeByRows(nodes, edges);
  if (nodes.some((n) => n.at)) return placeByPosition(nodes, edges);
  return placeByDagre(nodes, edges, direction);
}

function usePlaced(
  nodes: FlowNode[],
  edges: FlowEdge[],
  direction: "LR" | "TB",
): Placed {
  return useMemo(
    () => place(nodes, edges, direction),
    [nodes, edges, direction],
  );
}

// The reader may pan; nothing else responds, and the page still scrolls.
const READ_ONLY = {
  nodesDraggable: false,
  nodesConnectable: false,
  nodesFocusable: false,
  edgesFocusable: false,
  elementsSelectable: false,
  panOnDrag: true,
  zoomOnScroll: false,
  zoomOnDoubleClick: false,
  preventScrolling: false,
};

// A read-only, pannable diagram. Nodes are placed in fixed rows when any
// node names a row, at their positions when any has one, else by dagre.
// In rows the controls move to the top, as at the bottom-left they would
// cover the last band's name.
export function Flow({
  nodes,
  edges,
  direction = "LR",
  height = 320,
  legend,
  tones,
}: FlowProps): React.ReactNode {
  const isClient = useIsClient();
  const theme = useTheme();
  const rows = nodes.some((n) => n.row);
  const graph = usePlaced(nodes, edges, direction);
  const { box, onInit } = useFitOnResize();
  return (
    <div
      className="rfc-flow not-prose my-6 flex flex-col rounded-xl border border-fd-border"
      style={{ height }}
    >
      {(legend ?? tones) && <Legend legend={legend} tones={tones} />}
      <div ref={box} className="min-h-0 flex-1">
        {isClient && (
          <ReactFlow
            nodes={graph.nodes}
            edges={graph.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            forceColorMode={theme}
            onInit={onInit}
            fitView
            fitViewOptions={FIT}
            minZoom={0.2}
            {...READ_ONLY}
          >
            <Controls
              showInteractive={false}
              position={rows ? "top-right" : "bottom-left"}
            />
          </ReactFlow>
        )}
      </div>
    </div>
  );
}
