import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isId, type RunId } from "@corbits-experimental/core-protocol";

// A lock older than this belongs to a process that died holding it; a
// critical section under `withLock` is expected to finish in milliseconds.
const STALE_MS = 10_000;
const SPIN_MS = 2;

// The `code` of a Node file-system error (ENOENT, EEXIST, ...).
export const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error ? String(error.code) : undefined;

// What `read` resolves to, or undefined when the file or directory it reads
// does not exist.
export async function ifExists<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

// The run directories under `dir`: a scan, as a directory has no index.
// Anything else in `dir` (another store's file, a `.DS_Store`) is no run,
// and a store nothing has been written to yet has no `dir`.
export async function runDirs(dir: string): Promise<RunId[]> {
  const entries = await ifExists(readdir(dir, { withFileTypes: true }));
  return (entries ?? [])
    .filter((entry) => entry.isDirectory() && isId(entry.name))
    .map((entry) => entry.name);
}

// The parsed file, or undefined when there is none.
export async function readJson<T>(path: string): Promise<T | undefined> {
  const text = await ifExists(readFile(path, "utf8"));
  return text === undefined ? undefined : (JSON.parse(text) as T);
}

async function writeSynced(
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const handle = await open(path, "w");
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Readers see the old file or the new one, never a torn write; nothing else
// is left when it fails.
export async function writeAtomic(
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeSynced(temp, content);
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

// Either call may lose a race with the holder releasing; both are harmless.
const ignore = (): void => {};

const isStale = async (path: string): Promise<boolean> =>
  Date.now() - (await stat(path)).mtimeMs > STALE_MS;

// Breaking a stale lock is itself done under `<lock>.break`, taken with
// O_EXCL, and the lock is stat'ed again under it: two waiters that both saw
// the dead holder's lock would otherwise both unlink, the second the lock
// the first had just taken, and both would hold it. A breaker left by a
// process that died in these few lines is stale in turn and removed.
async function breakIfStale(path: string): Promise<void> {
  const breaker = `${path}.break`;
  try {
    if (!(await isStale(path))) return;
    await (await open(breaker, "wx")).close();
  } catch (error) {
    const dead = await isStale(breaker).catch(() => false);
    if (errorCode(error) === "EEXIST" && dead) {
      await unlink(breaker).catch(ignore);
    }
    return;
  }
  try {
    if (await isStale(path)) await unlink(path);
  } catch {
    ignore();
  } finally {
    await unlink(breaker).catch(ignore);
  }
}

async function takeLock(path: string): Promise<void> {
  try {
    await (await open(path, "wx")).close();
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
    await breakIfStale(path);
    await sleep(SPIN_MS);
    return takeLock(path);
  }
}

// Runs `body` holding `<dir>/<name>`. O_EXCL create of the lock file is the
// mutex, so other processes on the same directory are excluded as well as
// concurrent calls here; `dir` is created if missing.
export async function withLock<T>(
  dir: string,
  name: string,
  body: () => Promise<T>,
): Promise<T> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await takeLock(path);
  try {
    return await body();
  } finally {
    await unlink(path).catch(ignore);
  }
}
