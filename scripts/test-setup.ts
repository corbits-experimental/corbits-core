// Preloaded by bunfig.toml for every `bun test` run from the repository
// root. Suites that spawn processes or wait on real timers (sidecars, mail,
// Postgres) outlive Bun's 5 s default; a test that hangs still fails.
import { setDefaultTimeout } from "bun:test";

setDefaultTimeout(30_000);
