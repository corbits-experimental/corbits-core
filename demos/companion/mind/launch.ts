// Starting and stopping the demo's processes: the hub, the minds, the
// keeper and the bodies, each a child of the launcher, each stopped with it.
import { spawn } from "bun";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isFailed } from "@corbits-experimental/core";
import { connect, type Connected } from "@corbits-experimental/core-service";
import { companion } from "./companion.ts";
import {
  BODIES,
  LABELS,
  MIND_POOL,
  MIND_RUN,
  SHOWN,
  type Body,
} from "./config.ts";
import {
  holdCredentials,
  MINDS,
  type Credentials,
  type Mind,
} from "./credentials.ts";
import { Child } from "./child.ts";

const HERE = import.meta.dir;
export const BODY_DIR = resolve(HERE, "../body");

// The folder the tidy task is given, with a few files to sort.
const DOWNLOADS = [
  "notes.txt",
  "desk-manual.pdf",
  "level.png",
  "todo.txt",
  "receipt.pdf",
];

export class Launch {
  readonly children: Child[] = [];
  credentials!: Credentials;
  endpoint = "";

  constructor(
    readonly dataDir: string,
    private readonly echo: boolean,
  ) {}

  // The data directory's folders and credentials: the credentials it
  // already holds, unless `newTokens` asks for new ones. Answers the names
  // given a new token.
  async prepare(
    options: { readonly newTokens?: boolean } = {},
  ): Promise<readonly string[]> {
    const downloads = join(this.dataDir, "folders", "Downloads");
    await mkdir(downloads, { recursive: true });
    await Promise.all(
      DOWNLOADS.map((name) => writeFile(join(downloads, name), `${name}\n`)),
    );
    const held = holdCredentials(this.dataDir, {
      renew: options.newTokens === true,
    });
    this.credentials = held.credentials;
    return held.made;
  }

  private start(
    name: string,
    cmd: string[],
    env: Record<string, string>,
  ): Child {
    const child = new Child(
      name,
      spawn(cmd, {
        env: { ...process.env, ...env },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      }),
      this.echo,
    );
    this.children.push(child);
    return child;
  }

  async hub(): Promise<Connected> {
    const hub = this.start("hub", ["bun", join(HERE, "hub.ts")], {
      COMPANION_DATA: this.dataDir,
    });
    this.endpoint = (await hub.line(/^hub /u)).slice("hub ".length);
    return connect({ hub: this.endpoint, token: this.credentials.operator });
  }

  async mind(name: Mind): Promise<Child> {
    const mind = this.start(name, ["bun", join(HERE, "mind.ts")], {
      HUB_URL: this.endpoint,
      HUB_TOKEN: this.credentials.minds[name],
      COMPANION_DATA: this.dataDir,
    });
    await mind.line(/^mind ready/u);
    return mind;
  }

  minds(): Promise<Child[]> {
    return Promise.all(MINDS.map((m) => this.mind(m)));
  }

  async keeper(): Promise<Child> {
    const keeper = this.start("keeper", ["bun", join(HERE, "keeper.ts")], {
      HUB_URL: this.endpoint,
      HUB_KEEPER_TOKEN: this.credentials.keeper,
    });
    await keeper.line(/^keeper ready/u);
    return keeper;
  }

  // Headless, a body draws and plays on SDL's dummy drivers; with
  // `audioDir` it writes each line it plays there as a WAV file.
  body(name: Body, options: { headless: boolean; audioDir?: string }): Child {
    const program = join(
      BODY_DIR,
      ".pio",
      "build",
      `emulator_${name}`,
      "program",
    );
    if (!existsSync(program)) {
      throw new Error(
        `no ${program}: build the bodies first (pio run, in ${BODY_DIR})`,
      );
    }
    const { executor, principal } = this.credentials.bodies[name];
    return this.start(
      `body-${name}`,
      [
        program,
        "--hub",
        this.endpoint,
        "--run",
        MIND_RUN,
        ...(options.audioDir === undefined
          ? []
          : ["--audio-out", options.audioDir]),
      ],
      {
        BODY_EXECUTOR_TOKEN: executor,
        BODY_PRINCIPAL_TOKEN: principal,
        ...(options.headless
          ? { SDL_VIDEODRIVER: "dummy", SDL_AUDIODRIVER: "dummy" }
          : {}),
      },
    );
  }

  async stop(): Promise<void> {
    await Promise.all(this.children.map((c) => c.kill()));
  }
}

// pio builds what changed since the last build, and only that.
export async function buildBodies(): Promise<void> {
  const build = spawn(
    ["pio", "run", ...BODIES.flatMap((b) => ["-e", `emulator_${b}`])],
    {
      cwd: BODY_DIR,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if ((await build.exited) === 0) return;
  console.error(await new Response(build.stdout).text());
  console.error(await new Response(build.stderr).text());
  throw new Error("the bodies did not build");
}

const ENDED = new Set(["completed", "failed", "cancelled"]);

// The mind's run, started once and found again on every later launch:
// the conversation outlives every process. One that has ended decides
// nothing any more, so a launch that finds it so says why rather than
// leave Pip mute.
export async function startMind(app: Connected): Promise<void> {
  const found = await app
    .open(MIND_RUN)
    .state()
    .catch((error: unknown) => {
      if (isFailed(error, "no-such-run")) return null;
      throw error;
    });
  if (found === null) {
    await app.start(companion, SHOWN.started, {
      runId: MIND_RUN,
      pool: MIND_POOL,
      labels: { ...LABELS },
    });
    return;
  }
  const { status, error } = found.status;
  if (ENDED.has(status)) {
    throw new Error(
      `run ${MIND_RUN} has ended, ${status}${error ? ` (${error.message})` : ""}: to start a new conversation, move hub.db in its data directory aside (credentials.env keeps the devices' tokens)`,
    );
  }
}
