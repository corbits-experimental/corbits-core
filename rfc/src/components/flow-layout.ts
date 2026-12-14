import { graphlib, layout } from "@dagrejs/dagre";
import { type Edge, MarkerType, type Node, Position } from "@xyflow/react";

export type Tone = "app" | "layer" | "hotspot" | "foundation";
export type EdgeKind = "allowed" | "documented" | "violation" | "cross";

export interface FlowNode {
  id: string;
  label: string;
  group?: string;
  // Nodes with a row are placed in fixed rows instead of by dagre.
  row?: string;
  // Neighbouring rows with the same lane are drawn as one band.
  lane?: string;
  // Nodes with a position are placed there, by their centre.
  at?: { x: number; y: number };
  // Drawn as a hexagon of this size behind the other nodes.
  hexagon?: { width: number; height: number };
  tone?: Tone;
}

export interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  kind?: EdgeKind;
  faint?: boolean;
}

export type FlowLegend = Partial<Record<EdgeKind, string>>;
export type FlowTones = Partial<Record<Tone, string>>;

export interface Placed {
  nodes: Node[];
  edges: Edge[];
}

export const NODE_HEIGHT = 40;
export const GROUP_PAD = 14;
export const GROUP_LABEL = 22;

// Colours are CSS variables so each theme sets its own (see app.css).
// Coloured kinds sit above the grey ones so they stay visible where
// lines cross.
export const EDGE_STYLE: Record<
  EdgeKind,
  { stroke: string; width: number; dash?: string; zIndex: number }
> = {
  allowed: { stroke: "var(--rfc-edge-allowed)", width: 1, zIndex: 1 },
  documented: {
    stroke: "var(--rfc-edge-documented)",
    width: 1.75,
    dash: "6 4",
    zIndex: 2,
  },
  violation: { stroke: "var(--rfc-edge-violation)", width: 2.5, zIndex: 3 },
  cross: { stroke: "var(--rfc-edge-cross)", width: 1.75, zIndex: 2 },
};

// dagre needs sizes before React Flow measures anything, so they are
// estimated from the label.
export function nodeWidth(label: string): number {
  return Math.min(260, Math.max(96, label.length * 7.5 + 32));
}

// A dashed box around the members of one group, with room for its label.
export function cluster(group: string, members: Node[]): Node {
  const left = Math.min(...members.map((m) => m.position.x)) - GROUP_PAD;
  const top =
    Math.min(...members.map((m) => m.position.y)) - GROUP_PAD - GROUP_LABEL;
  const right =
    Math.max(...members.map((m) => m.position.x + (m.width ?? 0))) + GROUP_PAD;
  const bottom =
    Math.max(...members.map((m) => m.position.y + (m.height ?? 0))) + GROUP_PAD;
  return {
    id: `group:${group}`,
    type: "cluster",
    data: { label: group },
    position: { x: left, y: top },
    width: right - left,
    height: bottom - top,
    zIndex: 0,
  };
}

export function toNode(
  n: FlowNode,
  x: number,
  y: number,
  zIndex: number,
): Node {
  return {
    id: n.id,
    data: { label: n.label },
    position: { x, y },
    width: nodeWidth(n.label),
    height: NODE_HEIGHT,
    className: n.tone ? `rfc-tone-${n.tone}` : undefined,
    style: { fontSize: 13, padding: "8px 10px" },
    zIndex,
  };
}

// Grey edges are many, so they recede; faint ones recede further.
function opacity(e: FlowEdge): number {
  if (e.kind !== "allowed") return 1;
  return e.faint ? 0.22 : 0.6;
}

export function toEdge(e: FlowEdge, i: number): Edge {
  const look = e.kind ? EDGE_STYLE[e.kind] : undefined;
  return {
    id: `e${i}:${e.from}->${e.to}`,
    source: e.from,
    target: e.to,
    label: e.label,
    type: "smoothstep",
    markerEnd: { type: MarkerType.ArrowClosed, color: look?.stroke },
    labelStyle: { fontSize: 12 },
    style: look && {
      stroke: look.stroke,
      strokeWidth: look.width,
      strokeDasharray: look.dash,
      opacity: opacity(e),
    },
    zIndex: look?.zIndex ?? 2,
  };
}

export function placeByDagre(
  nodes: FlowNode[],
  edges: FlowEdge[],
  direction: "LR" | "TB",
): Placed {
  const g = new graphlib.Graph({ compound: true });
  g.setGraph({
    rankdir: direction,
    nodesep: 36,
    ranksep: 64,
    marginx: 8,
    marginy: 8,
  });
  g.setDefaultEdgeLabel(() => ({}));
  const groups = new Set(nodes.flatMap((n) => (n.group ? [n.group] : [])));
  for (const group of groups) g.setNode(`group:${group}`, {});
  for (const n of nodes) {
    g.setNode(n.id, { width: nodeWidth(n.label), height: NODE_HEIGHT });
    if (n.group) g.setParent(n.id, `group:${n.group}`);
  }
  for (const e of edges) g.setEdge(e.from, e.to);
  layout(g);

  const horizontal = direction === "LR";
  const placed: Node[] = nodes.map((n) => {
    const { x, y, width, height } = g.node(n.id);
    return {
      ...toNode(n, x - width / 2, y - height / 2, 1),
      width,
      height,
      sourcePosition: horizontal ? Position.Right : Position.Bottom,
      targetPosition: horizontal ? Position.Left : Position.Top,
    };
  });

  const clusters = [...groups].map((group) =>
    cluster(
      group,
      placed.filter((_, i) => nodes[i]?.group === group),
    ),
  );
  return {
    nodes: [...clusters, ...placed],
    edges: edges.map((e, i) => toEdge(e, i)),
  };
}
