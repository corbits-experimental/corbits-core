// Preloaded by bunfig.toml for every `bun test` run from the repository
// root. Suites that spawn processes or wait on real timers (sidecars, mail,
// Postgres) outlive Bun's 5 s default; a test that hangs still fails.
// Bun runs a preload once and forgets this limit after the first test file,
// so it serves a run of one file; `bun run test` gives a run of many the
// same limit as a flag, which holds in every file.
import { setDefaultTimeout } from "bun:test";

setDefaultTimeout(30_000);
