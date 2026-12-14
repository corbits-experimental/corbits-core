import type { Node } from "@xyflow/react";
import {
  type FlowEdge,
  type FlowNode,
  NODE_HEIGHT,
  type Placed,
  toEdge,
  toNode,
} from "./flow-layout";
import { boxWidth } from "./flow-rows";

const LINE = 16;
const NODE_Z = 10;

interface Point {
  x: number;
  y: number;
}

// A label may list several items, one per line, so the box grows down.
function boxSize(label: string): { width: number; height: number } {
  const lines = label.split("\n");
  return {
    width: Math.max(...lines.map((l) => boxWidth(l))),
    height: Math.max(NODE_HEIGHT, LINE * (lines.length + 1) + 2),
  };
}

function box(n: FlowNode, at: Point): Node {
  const { width, height } = boxSize(n.label);
  const base = toNode(n, at.x - width / 2, at.y - height / 2, NODE_Z);
  return {
    ...base,
    width,
    height,
    style: {
      ...base.style,
      padding: "8px 6px",
      lineHeight: `${LINE}px`,
      whiteSpace: "pre-line",
    },
  };
}

function hexagon(n: FlowNode, at: Point): Node {
  const { width, height } = n.hexagon ?? { width: 0, height: 0 };
  return {
    id: n.id,
    type: "hexagon",
    data: { label: n.label },
    position: { x: at.x - width / 2, y: at.y - height / 2 },
    width,
    height,
    zIndex: 0,
  };
}

function centre(n: Node): Point {
  return {
    x: n.position.x + (n.width ?? 0) / 2,
    y: n.position.y + (n.height ?? 0) / 2,
  };
}

// Where the line from a box's centre towards a point leaves the box, so
// arrows end at the border wherever the other box sits.
function border(n: Node, towards: Point): Point {
  const c = centre(n);
  const dx = towards.x - c.x;
  const dy = towards.y - c.y;
  const scale = Math.min(
    dx === 0 ? Infinity : (n.width ?? 0) / 2 / Math.abs(dx),
    dy === 0 ? Infinity : (n.height ?? 0) / 2 / Math.abs(dy),
  );
  return { x: c.x + dx * scale, y: c.y + dy * scale };
}

// Nodes go where the data puts them; edges are straight lines between
// box borders.
export function placeByPosition(nodes: FlowNode[], edges: FlowEdge[]): Placed {
  const placed = nodes.map((n) => {
    const at = n.at ?? { x: 0, y: 0 };
    return n.hexagon ? hexagon(n, at) : box(n, at);
  });
  const by = new Map(placed.map((n) => [n.id, n]));
  const paths = edges.flatMap((e, i) => {
    const s = by.get(e.from);
    const t = by.get(e.to);
    if (!s || !t) return [];
    const a = border(s, centre(t));
    const b = border(t, centre(s));
    return [
      {
        ...toEdge(e, i),
        type: "path",
        data: { path: `M${a.x},${a.y} L${b.x},${b.y}` },
      },
    ];
  });
  return { nodes: placed, edges: paths };
}
