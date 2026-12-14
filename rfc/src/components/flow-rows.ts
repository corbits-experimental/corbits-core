import type { Node } from "@xyflow/react";
import {
  cluster,
  type FlowEdge,
  type FlowNode,
  GROUP_LABEL,
  GROUP_PAD,
  NODE_HEIGHT,
  type Placed,
  toEdge,
  toNode,
} from "./flow-layout";

const NODE_GAP = 8;
// Room for a row's name, wrapped to two lines if need be, so every name
// in a column starts at the same x and no box covers it.
const GUTTER = 100;
const BAND_PAD = 12;
// Wide enough that edges are seen leaving one band and entering the next.
const BAND_GAP = 40;
// Rows that share a lane sit in one band, far enough apart that the
// edges between them can be followed.
const LANE_GAP = 36;
const COLUMN_GAP = 40;
// Nodes sit above edges here: with many crossing edges the labels
// would otherwise be hidden. Bands sit below them, with the clusters.
const NODE_Z = 10;
const BAND_Z = 0;

interface Row {
  group?: string;
  name: string;
  lane?: string;
  members: FlowNode[];
}

type Side = "top" | "bottom";

interface End {
  edge: number;
  end: "source" | "target";
  other: number;
}

// Rows in first-appearance order, keyed by group so two groups can
// each have a row of the same name.
function rowsOf(nodes: FlowNode[]): Row[] {
  const rows = new Map<string, Row>();
  for (const n of nodes) {
    const key = `${n.group ?? ""}\u0000${n.row ?? ""}`;
    const row = rows.get(key) ?? {
      group: n.group,
      name: n.row ?? "",
      lane: n.lane,
      members: [],
    };
    row.members.push(n);
    rows.set(key, row);
  }
  return [...rows.values()];
}

// Tighter than dagre's estimate: the widest diagrams are row layouts,
// and every pixel saved here enlarges the text once the view is fitted.
// Character classes keep short and narrow labels from getting a wide
// box; the 8% covers fonts wider than the system one.
export function boxWidth(label: string): number {
  let text = 0;
  for (const c of label) {
    if (/[ijlftr.,:; -]/u.test(c)) text += 4.2;
    else if (/[mwA-Z]/u.test(c)) text += 11;
    else text += 7.4;
  }
  return Math.max(44, Math.ceil(text * 1.08 + 16));
}

function rowWidth(row: Row): number {
  const widths = row.members.map((n) => boxWidth(n.label));
  return widths.reduce((sum, w) => sum + w, 0) + NODE_GAP * (widths.length - 1);
}

function bandWidth(content: number): number {
  return GUTTER + content + 2 * BAND_PAD;
}

function layMembers(
  row: Row,
  left: number,
  width: number,
  top: number,
): Node[] {
  const inner = width - GUTTER - 2 * BAND_PAD;
  let x = left + GUTTER + BAND_PAD + (inner - rowWidth(row)) / 2;
  return row.members.map((n) => {
    const base = toNode(n, x, top, NODE_Z);
    const node = {
      ...base,
      width: boxWidth(n.label),
      style: { ...base.style, padding: "8px 6px" },
    };
    x += node.width + NODE_GAP;
    return node;
  });
}

// Rows as bands down a column, each band's name in its left gutter and
// its nodes centred in the rest. Neighbouring rows with the same lane
// share one band, named after the lane.
function layRows(
  rows: Row[],
  left: number,
  width: number,
  top: number,
): Node[] {
  const out: Node[] = [];
  let y = top;
  for (let i = 0; i < rows.length;) {
    const first = rows[i];
    if (!first) break;
    let j = i + 1;
    while (first.lane && rows[j]?.lane === first.lane) j += 1;
    const lane = rows.slice(i, j);
    const height =
      lane.length * NODE_HEIGHT + (lane.length - 1) * LANE_GAP + 2 * BAND_PAD;
    const label = first.lane ?? first.name;
    out.push({
      id: `row:${first.group ?? ""}:${label}`,
      type: "band",
      data: { label, gutter: GUTTER },
      position: { x: left, y },
      width,
      height,
      zIndex: BAND_Z,
    });
    const bandTop = y;
    lane.forEach((row, k) => {
      const rowTop = bandTop + BAND_PAD + k * (NODE_HEIGHT + LANE_GAP);
      out.push(...layMembers(row, left, width, rowTop));
    });
    y += height + BAND_GAP;
    i = j;
  }
  return out;
}

function center(n: Node): number {
  return n.position.x + (n.width ?? 0) / 2;
}

// Where each edge leaves and enters: downward edges leave the bottom and
// enter the top, upward edges the reverse, and edges within a row loop
// under it. Ends that share a side are spread across it in the order of
// the nodes at their other ends, so they do not cross at the box.
function attach(
  edges: FlowEdge[],
  at: Map<string, Node>,
): Map<string, { x: number; y: number }> {
  const sides = new Map<string, End[]>();
  const add = (id: string, side: Side, end: End): void => {
    const key = `${id}:${side}`;
    sides.set(key, [...(sides.get(key) ?? []), end]);
  };
  edges.forEach((e, i) => {
    const s = at.get(e.from);
    const t = at.get(e.to);
    if (!s || !t) return;
    const down = t.position.y > s.position.y;
    const up = t.position.y < s.position.y;
    add(e.from, up ? "top" : "bottom", {
      edge: i,
      end: "source",
      other: center(t),
    });
    add(e.to, down ? "top" : "bottom", {
      edge: i,
      end: "target",
      other: center(s),
    });
  });
  const points = new Map<string, { x: number; y: number }>();
  for (const [key, ends] of sides) {
    const split = key.lastIndexOf(":");
    const node = at.get(key.slice(0, split));
    if (!node) continue;
    const width = node.width ?? 0;
    const y =
      key.slice(split + 1) === "top"
        ? node.position.y
        : node.position.y + NODE_HEIGHT;
    ends.sort((a, b) => a.other - b.other);
    ends.forEach((end, i) => {
      const x =
        node.position.x + width * (0.15 + (0.7 * (i + 0.5)) / ends.length);
      points.set(`${end.edge}:${end.end}`, { x, y });
    });
  }
  return points;
}

function curve(
  s: { x: number; y: number },
  t: { x: number; y: number },
  sameRow: boolean,
): string {
  if (sameRow) {
    const dip = 16 + Math.min(40, Math.abs(t.x - s.x) * 0.1);
    return `M${s.x},${s.y} C${s.x},${s.y + dip} ${t.x},${t.y + dip} ${t.x},${t.y}`;
  }
  const bend = Math.max(24, Math.abs(t.y - s.y) * 0.45) * Math.sign(t.y - s.y);
  return `M${s.x},${s.y} C${s.x},${s.y + bend} ${t.x},${t.y - bend} ${t.x},${t.y}`;
}

interface Columns {
  nodes: Node[];
  clusters: Node[];
  extent: number;
}

function layColumns(rows: Row[], groups: string[]): Columns {
  const nodes: Node[] = [];
  const clusters: Node[] = [];
  let left = 0;
  for (const group of groups) {
    const own = rows.filter((r) => r.group === group);
    const width = bandWidth(Math.max(...own.map((r) => rowWidth(r))));
    const laid = layRows(own, left, width, 0);
    clusters.push(cluster(group, laid));
    nodes.push(...laid);
    left += width + 2 * GROUP_PAD + COLUMN_GAP;
  }
  return { nodes, clusters, extent: left > 0 ? left - COLUMN_GAP : 0 };
}

function bottomOf(nodes: Node[]): number {
  return Math.max(...nodes.map((n) => n.position.y + (n.height ?? 0)));
}

function route(edges: FlowEdge[], placed: Node[]): Placed["edges"] {
  const at = new Map(placed.map((n) => [n.id, n]));
  const points = attach(edges, at);
  return edges.flatMap((e, i) => {
    const s = points.get(`${i}:source`);
    const t = points.get(`${i}:target`);
    if (!s || !t) return [];
    const sameRow = at.get(e.from)?.position.y === at.get(e.to)?.position.y;
    return [
      { ...toEdge(e, i), type: "path", data: { path: curve(s, t, sameRow) } },
    ];
  });
}

// Groups become columns side by side, and the n-th row of each group
// lines up with the n-th row of the others. Rows outside any group are
// bands as wide as the columns together: those listed before the first
// grouped row go above the columns, the rest below.
export function placeByRows(nodes: FlowNode[], edges: FlowEdge[]): Placed {
  const rows = rowsOf(nodes);
  const groups = [...new Set(rows.flatMap((r) => (r.group ? [r.group] : [])))];
  const columns = layColumns(rows, groups);
  const first = rows.findIndex((r) => r.group);
  const above = rows.filter((r, i) => !r.group && i < first);
  const below = rows.filter((r, i) => !r.group && i > first);
  const outer = groups.length > 0 ? GROUP_PAD : 0;
  const span = Math.max(
    columns.extent,
    ...[...above, ...below].map((r) => bandWidth(rowWidth(r))),
  );
  const top = layRows(above, -outer, span, 0);
  const shift =
    top.length > 0 ? bottomOf(top) + BAND_GAP + GROUP_PAD + GROUP_LABEL : 0;
  const moved = (n: Node): Node => ({
    ...n,
    position: { x: n.position.x, y: n.position.y + shift },
  });
  const clusters = columns.clusters.map(moved);
  const floor = Math.max(
    -BAND_GAP,
    ...[...top, ...clusters].map((n) => bottomOf([n])),
  );
  const placed = [
    ...top,
    ...columns.nodes.map(moved),
    ...layRows(below, -outer, span, floor + BAND_GAP),
  ];
  return { nodes: [...clusters, ...placed], edges: route(edges, placed) };
}
