import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memory, runtime } from "../../index.ts";
import { sqlite } from "../../sqlite.ts";
import { thrown } from "./pieces.ts";

const dir = await mkdtemp(join(tmpdir(), "killed-"));
afterAll(() => rm(dir, { recursive: true }));

const program = join(import.meta.dir, "programs/killed.ts");
type Child = Bun.Subprocess<"ignore", "pipe", "inherit">;
const begin = (file: string, turn: string): Child =>
  Bun.spawn([process.execPath, program, join(dir, file), turn], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
async function inTheCall(file: string): Promise<Child> {
  const first = begin(file, "first");
  await first.stdout.getReader().read();
  return first;
}

test("reclaim: a killed program's run goes on in the next at once", async () => {
  const first = await inTheCall("killed.db");
  first.kill("SIGKILL");
  await first.exited;
  const since = Date.now();
  const second = begin("killed.db", "second");
  expect((await new Response(second.stdout).text()).trim()).toBe("done");
  expect(Date.now() - since).toBeLessThan(10_000);
}, 30_000);

test("reclaim takes nothing from a process that lives, and says so; once that is killed its lease runs out", async () => {
  const first = await inTheCall("lives.db");
  const second = begin("lives.db", "second");
  const said = new Response(second.stdout).text();
  expect(await Promise.race([said, Bun.sleep(4000)])).toBeUndefined();
  first.kill("SIGKILL");
  const lines = (await said).trim().split("\n");
  expect(lines[0]).toContain("open elsewhere too");
  expect(lines.at(-1)).toBe("done");
}, 60_000);

const held = (file: Database): unknown =>
  file.query("SELECT run_id FROM leases WHERE expires_at > ?").all(Date.now());

test("reclaim takes back only what is its own, and only while nobody else has the file open", () => {
  using database = new Database(join(dir, "open.db"));
  sqlite(database)[Symbol.dispose]();
  const later = Date.now() + 60_000;
  database.run(
    "INSERT INTO leases (run_id, lease, executor_id, expires_at) VALUES ('mine', 1, 'me', ?1), ('other', 1, 'you', ?1)",
    [later],
  );
  const heard: string[] = [];
  const claim = (stores: ReturnType<typeof sqlite>): unknown =>
    runtime({
      stores,
      executorId: "me",
      reclaim: true,
      onWarning: (m) => heard.push(m),
    });
  {
    using _ = sqlite(database);
    symlinkSync(join(dir, "open.db"), join(dir, "link.db"));
    using second = sqlite(join(dir, "link.db"));
    claim(second);
    expect(heard).toHaveLength(1);
    expect(held(database)).toHaveLength(2);
  }
  // An open database is its owner's: it is not closed with the stores.
  using alone = sqlite(database);
  claim(alone);
  expect(heard).toHaveLength(1);
  expect(held(database)).toEqual([{ run_id: "other" }]);
});

test("reclaim needs a file that can be asked who has it open", () => {
  const stores = memory();
  expect(thrown(() => runtime({ stores, reclaim: true }))).toContain("sqlite");
});
