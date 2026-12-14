// How state moves in Core: one log, read-only projections of it, and an
// executor that is the only thing appending. Drawn by hand as the
// layout carries the meaning and no graph layout would keep it.

export const GREEN = "var(--rfc-tone-layer)";
const AMBER = "var(--rfc-tone-app)";
const BLUE = "var(--rfc-tone-foundation)";
export const PURPLE = "var(--rfc-edge-documented)";
export const GREY = "var(--color-fd-muted-foreground)";

export const tint = (colour: string): string =>
  `color-mix(in oklab, ${colour} 16%, var(--color-fd-card))`;

const LOG = { x: 44, y: 72, width: 230, row: 30 };
const EVENTS = [
  "run.started",
  "step.started",
  "outcome.inference.complete",
  "gate.opened",
  "timer.set",
  "input.answer",
  "intent.tools.run",
  "outcome.tools.run",
  "step.completed",
  "…",
];
const LOG_BOTTOM = LOG.y + LOG.row * EVENTS.length;

const VIEWS = ["hub rows", "conversation", "steps, gates, timers", "usage"];
const VIEW_BOX = { x: 330, y: 40, width: 830, height: 92 };

const SENDER = { x: 330, width: 230, height: 40 };
const PORTS = { x: 604, width: 22 };
const EXECUTOR = { x: 900, y: 180, width: 260, height: 208 };
const SENDERS: [label: string, sends: string, colour?: string][] = [
  ["Builder (L3)", "input", AMBER],
  ["hub (L2)", "input", GREEN],
  ["transport (L1)", "message → input"],
  ["inference, tools (L1)", "outcome"],
];
const senderY = (i: number): number => 180 + i * 56;

function Markers(): React.ReactNode {
  const heads: [id: string, colour: string][] = [
    ["grey", GREY],
    ["green", GREEN],
    ["purple", PURPLE],
  ];
  return (
    <defs>
      {heads.map(([id, colour]) => (
        <marker
          key={id}
          id={`log-diagram-${id}`}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0,0 L10,5 L0,10 z" fill={colour} />
        </marker>
      ))}
    </defs>
  );
}

function Log(): React.ReactNode {
  return (
    <g>
      <text x={LOG.x} y={LOG.y - 14} fontSize="12" fill={GREY}>
        The one source of truth: an append-only log
      </text>
      {EVENTS.map((kind, i) => {
        const y = LOG.y + i * LOG.row;
        const last = i === EVENTS.length - 1;
        return (
          <g key={kind}>
            {!last && (
              <text x={LOG.x - 14} y={y + 19} fontSize="11" fill={GREY}>
                {i + 1}
              </text>
            )}
            <rect
              x={LOG.x}
              y={y}
              width={LOG.width}
              height={LOG.row}
              fill={last ? "none" : tint(GREEN)}
              stroke={GREEN}
            />
            <text
              x={LOG.x + LOG.width / 2}
              y={y + 19}
              fontSize="12.5"
              textAnchor="middle"
              fontFamily="var(--font-mono, ui-monospace, monospace)"
            >
              {kind}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function Views(): React.ReactNode {
  const gap = 12;
  const width = (VIEW_BOX.width - gap * (VIEWS.length + 1)) / VIEWS.length;
  return (
    <g>
      <rect
        {...VIEW_BOX}
        rx="6"
        fill="none"
        stroke={GREY}
        strokeDasharray="7 5"
      />
      <text x={VIEW_BOX.x + 12} y={VIEW_BOX.y + 20} fontSize="12" fill={GREY}>
        What a director or a product reads is a read-only projection of the log
      </text>
      {VIEWS.map((view, i) => {
        const x = VIEW_BOX.x + gap + i * (width + gap);
        return (
          <g key={view}>
            <rect
              x={x}
              y={VIEW_BOX.y + 34}
              width={width}
              height={44}
              rx="4"
              fill="none"
              stroke={GREY}
              strokeDasharray="2 4"
            />
            <text
              x={x + width / 2}
              y={VIEW_BOX.y + 61}
              fontSize="13"
              textAnchor="middle"
            >
              {view}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function Senders(): React.ReactNode {
  const portsRight = PORTS.x + PORTS.width;
  return (
    <g>
      {SENDERS.map(([label, sends, colour], i) => {
        const y = senderY(i);
        const mid = y + SENDER.height / 2;
        return (
          <g key={label}>
            <rect
              x={SENDER.x}
              y={y}
              width={SENDER.width}
              height={SENDER.height}
              rx="4"
              fill={colour ? tint(colour) : "var(--color-fd-card)"}
              stroke={colour ?? GREY}
            />
            <text
              x={SENDER.x + SENDER.width / 2}
              y={mid + 4.5}
              fontSize="13"
              textAnchor="middle"
            >
              {label}
            </text>
            <path
              d={`M${SENDER.x + SENDER.width},${mid} H${PORTS.x - 2}`}
              stroke={GREY}
              markerEnd="url(#log-diagram-grey)"
            />
            <path
              d={`M${portsRight},${mid} H${EXECUTOR.x - 2}`}
              stroke={GREY}
              markerEnd="url(#log-diagram-grey)"
            />
            <text x={portsRight + 12} y={mid - 7} fontSize="11.5" fill={GREY}>
              {sends}
            </text>
          </g>
        );
      })}
    </g>
  );
}

function PortsAndExecutor(): React.ReactNode {
  const top = senderY(0) - 10;
  const bottom = senderY(SENDERS.length - 1) + SENDER.height + 10;
  return (
    <g>
      <text
        x={PORTS.x + PORTS.width / 2}
        y={top - 8}
        fontSize="12"
        textAnchor="middle"
        fill={BLUE}
      >
        ports
      </text>
      <rect
        x={PORTS.x}
        y={top}
        width={PORTS.width}
        height={bottom - top}
        fill={tint(BLUE)}
        stroke={BLUE}
      />
      <rect {...EXECUTOR} rx="4" fill={tint(PURPLE)} stroke={PURPLE} />
      <text
        x={EXECUTOR.x + EXECUTOR.width / 2}
        y={EXECUTOR.y + EXECUTOR.height / 2 + 5}
        fontSize="15"
        textAnchor="middle"
      >
        executor
      </text>
    </g>
  );
}

function Arrows(): React.ReactNode {
  const logRight = LOG.x + LOG.width;
  const readY = VIEW_BOX.y + VIEW_BOX.height / 2;
  const builderX = SENDER.x + SENDER.width / 2;
  const executorX = EXECUTOR.x + EXECUTOR.width / 2;
  const logX = LOG.x + LOG.width / 2;
  const turnY = LOG_BOTTOM + 58;
  return (
    <g fill="none">
      <path
        d={`M${logRight},${readY} H${VIEW_BOX.x - 3}`}
        stroke={GREEN}
        strokeWidth="2"
        strokeDasharray="7 5"
        markerEnd="url(#log-diagram-green)"
      />
      <text x={logRight + 6} y={readY - 9} fontSize="11.5" fill={GREEN}>
        read
      </text>
      <path
        d={`M${builderX},${VIEW_BOX.y + VIEW_BOX.height} V${senderY(0) - 3}`}
        stroke={GREEN}
        strokeWidth="2"
        strokeDasharray="7 5"
        markerEnd="url(#log-diagram-green)"
      />
      <path
        d={`M${executorX},${EXECUTOR.y + EXECUTOR.height} V${turnY} H${logX} V${LOG_BOTTOM + 4}`}
        stroke={PURPLE}
        strokeWidth="2"
        markerEnd="url(#log-diagram-purple)"
      />
      <text x={SENDER.x} y={turnY - 9} fontSize="12" fill={PURPLE}>
        append: only the executor writes events to the log
      </text>
    </g>
  );
}

export function LogDiagram(): React.ReactNode {
  return (
    <div className="rfc-flow not-prose my-6 overflow-x-auto rounded-xl border border-fd-border p-3">
      <svg
        viewBox={`0 0 1180 ${LOG_BOTTOM + 76}`}
        className="h-auto w-full min-w-[760px] fill-fd-foreground"
        role="img"
        aria-label="An append-only log on the left. Projections of the log are read by the product. The product, the hub and the adapters reach the executor through ports, and the executor appends events to the log."
      >
        <Markers />
        <Log />
        <Views />
        <Senders />
        <PortsAndExecutor />
        <Arrows />
      </svg>
    </div>
  );
}
