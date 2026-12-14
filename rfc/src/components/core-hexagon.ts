import type { FlowEdge, FlowNode, FlowTones } from "./flow-layout";

// Core as ports and adapters: nested hexagons with one centre, one
// ring per import level. The protocol is in the middle and the ports
// are its edge. Around them are the parts that import only the
// protocol, then what is assembled from those parts. A part imports
// nothing outside its own ring.

interface Size {
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

const PROTOCOL: Size = { width: 240, height: 170 };
const PORTS: Size = { width: 540, height: 360 };
const PARTS: Size = { width: 900, height: 700 };
const ASSEMBLIES: Size = { width: 1190, height: 940 };

// Things in a ring sit on the hexagon halfway between its two edges.
function between(inner: Size, outer: Size): Size {
  return {
    width: (inner.width + outer.width) / 2,
    height: (inner.height + outer.height) / 2,
  };
}

const PORT_LINE = between(PROTOCOL, PORTS);
const PART_LINE = between(PORTS, PARTS);
const ASSEMBLY_LINE = between(PARTS, ASSEMBLIES);

// Degrees clockwise from the right, y pointing down. Driven ports take
// the right, stores the left, and what the product assembles the top.
const PORT_LIST: [id: string, angle: number, adapters: string[]][] = [
  ["inference", -50, ["anthropic", "openai", "scripted"]],
  ["tools", -30, ["local", "posix", "lsp", "mail", "mcp"]],
  ["access", -10, ["static", "grants", "openfga", "cedar"]],
  ["secrets", 10, ["memory", "env", "infisical", "vault"]],
  ["isolation", 30, ["inprocess", "subprocess", "docker"]],
  ["transport", 50, ["memory", "http", "mail"]],
  ["log store", 144, ["memory", "jsonl", "sqlite", "postgres", "http"]],
  ["lease", 168, ["memory", "fs", "sqlite", "postgres", "http"]],
  ["inbox", 192, ["memory", "fs", "sqlite", "postgres", "http"]],
  ["crypto", 216, ["webcrypto"]],
];

function corners({ width, height }: Size): Point[] {
  return [
    { x: -width / 2, y: 0 },
    { x: -width / 4, y: -height / 2 },
    { x: width / 4, y: -height / 2 },
    { x: width / 2, y: 0 },
    { x: width / 4, y: height / 2 },
    { x: -width / 4, y: height / 2 },
  ];
}

// Where a ray from the centre at this angle crosses a hexagon's edge.
function onEdge(size: Size, angle: number): Point {
  const r = (angle * Math.PI) / 180;
  const d = { x: Math.cos(r), y: Math.sin(r) };
  const points = corners(size);
  let reach = Infinity;
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length] ?? p;
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const det = d.y * ex - d.x * ey;
    if (det === 0) return;
    const t = (p.y * ex - p.x * ey) / det;
    const u = (d.x * p.y - d.y * p.x) / det;
    if (t > 0 && u >= 0 && u <= 1) reach = Math.min(reach, t);
  });
  return { x: d.x * reach, y: d.y * reach };
}

const ring = (id: string, hexagon: Size): FlowNode => ({
  id: `ring:${id}`,
  label: id,
  at: { x: 0, y: 0 },
  hexagon,
});

// Outer rings first, so each inner ring is drawn over the one around it.
const nodes: FlowNode[] = [
  ring("assemblies, product", ASSEMBLIES),
  ring("parts", PARTS),
  ring("ports", PORTS),
  ring("protocol", PROTOCOL),
  {
    id: "protocol",
    label: "events\nport types\nrules",
    at: { x: 0, y: -6 },
    tone: "foundation",
  },
  // Under the host, so the host's import line is short and straight.
  {
    id: "executor",
    label: "executor",
    at: onEdge(PART_LINE, 250),
    tone: "layer",
  },
];
const edges: FlowEdge[] = [];

for (const [port, angle, adapters] of PORT_LIST) {
  nodes.push(
    {
      id: port,
      label: port,
      at: onEdge(PORT_LINE, angle),
      tone: "foundation",
    },
    {
      id: `${port}:adapters`,
      label: adapters.join("\n"),
      at: onEdge(PART_LINE, angle),
      tone: "layer",
    },
  );
  edges.push({ from: `${port}:adapters`, to: port });
}

nodes.push(
  {
    id: "helpers",
    label: "defineAgent\ndefineWorkflow",
    at: onEdge(PART_LINE, 285),
    tone: "layer",
  },
  {
    id: "host",
    label: "host: hub, worker",
    at: onEdge(ASSEMBLY_LINE, 250),
    tone: "layer",
  },
  {
    id: "builder",
    label: "Builder (product)",
    at: onEdge(ASSEMBLY_LINE, 270),
    tone: "app",
  },
  // The product writes it, so it has the product's colour.
  {
    id: "director",
    label: "director",
    at: onEdge(ASSEMBLY_LINE, 288),
    tone: "app",
  },
);
// Imports only. The host's imports of the adapters are left out: ten
// lines across the rings would hide everything else, and the nesting
// already says the host may import them.
edges.push(
  { from: "builder", to: "host" },
  { from: "builder", to: "director" },
  { from: "host", to: "executor" },
  { from: "director", to: "helpers" },
);

// One meaning per colour, the same as in the layer diagram.
export const coreTones: FlowTones = {
  foundation: "protocol",
  layer: "ships with Core, replaceable",
  app: "written by the product",
};

export const coreHexagon = { nodes, edges, tones: coreTones };
