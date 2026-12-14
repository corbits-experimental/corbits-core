import {
  createSecretsEnv,
  type EnvHandle,
} from "@corbits-experimental/core-adapter-secrets-env";
import {
  createSecretsInfisical,
  type InfisicalHandle,
} from "@corbits-experimental/core-adapter-secrets-infisical";
import { createSecretsMemory } from "@corbits-experimental/core-adapter-secrets-memory";
import {
  createSecretsVault,
  type VaultHandle,
} from "@corbits-experimental/core-adapter-secrets-vault";
import type { Secrets } from "@corbits-experimental/core-protocol";
import { required, type Env } from "@corbits-experimental/core-adapter-kit";
import { jsonOf, optional, type Choices } from "./env.ts";

// SECRETS_HANDLES: each handle's variable (read from the env map the app
// was given) or path and key, and the agents that may have it.
const handles = <H>(env: Env): Record<string, H> =>
  jsonOf<Record<string, H>>(env, "SECRETS_HANDLES", {});

export const SECRETS: Choices<Secrets> = {
  memory: ({ crypto }) => createSecretsMemory({ crypto, entries: {} }),
  env: ({ env, crypto }) =>
    createSecretsEnv({ crypto, env, handles: handles<EnvHandle>(env) }),
  infisical: ({ env, crypto }) =>
    createSecretsInfisical({
      crypto,
      token: required(env, "INFISICAL_TOKEN"),
      ...optional(env, "INFISICAL_BASE_URL", "baseUrl"),
      projectId: required(env, "INFISICAL_PROJECT_ID"),
      environment: required(env, "INFISICAL_ENVIRONMENT"),
      handles: handles<InfisicalHandle>(env),
    }),
  vault: ({ env, crypto }) =>
    createSecretsVault({
      crypto,
      address: required(env, "VAULT_ADDR"),
      token: required(env, "VAULT_TOKEN"),
      ...optional(env, "VAULT_MOUNT", "mount"),
      ...optional(env, "VAULT_NAMESPACE", "namespace"),
      handles: handles<VaultHandle>(env),
    }),
};
