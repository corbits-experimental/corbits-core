// A process the launcher started: its output lines echoed with its name
// and kept, so the launcher can wait for one.
import type { Subprocess } from "bun";

export interface Line {
  readonly text: string;
  readonly from: string;
}

export class Child {
  readonly lines: Line[] = [];

  constructor(
    readonly name: string,
    readonly process: Subprocess<"pipe", "pipe", "pipe">,
    echo: boolean,
  ) {
    void this.read(process.stdout, echo);
    void this.read(process.stderr, echo);
    void process.exited.then((code) => {
      const text = `exited ${String(code)} ${process.signalCode ?? ""}`;
      this.lines.push({ text, from: name });
      if (echo) console.log(`  [${name}] ${text}`);
    });
  }

  private async read(
    stream: ReadableStream<Uint8Array>,
    echo: boolean,
  ): Promise<void> {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of stream) {
      const parts = (rest + decoder.decode(chunk, { stream: true })).split(
        "\n",
      );
      rest = parts.pop() ?? "";
      for (const text of parts) {
        this.lines.push({ text, from: this.name });
        if (echo) console.log(`  [${this.name}] ${text}`);
      }
    }
  }

  // The first line matching `match`, waited for until `timeoutMs`.
  line(match: RegExp, timeoutMs = 20_000): Promise<string> {
    return this.awaitLine(match, Date.now() + timeoutMs);
  }

  private async awaitLine(match: RegExp, deadline: number): Promise<string> {
    const found = this.lines.find((l) => match.test(l.text));
    if (found) return found.text;
    if (this.process.exitCode !== null || Date.now() > deadline) {
      throw new Error(`${this.name}: no line matching ${String(match)}`);
    }
    await Bun.sleep(100);
    return this.awaitLine(match, deadline);
  }

  send(line: string): void {
    this.process.stdin.write(`${line}\n`);
    this.process.stdin.flush();
  }

  async kill(signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
    if (this.process.exitCode !== null) return;
    this.process.kill(signal);
    await this.process.exited;
  }
}
