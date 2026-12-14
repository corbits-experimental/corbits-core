import { createSecretsFromStore } from "@corbits-experimental/core-adapter-kit";
import {
  failed,
  type Crypto,
  type Secrets,
} from "@corbits-experimental/core-protocol";

export interface EnvHandle {
  // The variable holding the material; read at seal time, so a restart with
  // a rotated value is picked up without a new configuration.
  env: string;
  // Agents that may resolve this handle or have it sealed.
  allow: readonly string[];
  // Reported by resolve and required by seal; bump it when the value rotates.
  version?: string;
}

export interface SecretsEnvOptions {
  crypto: Crypto;
  // Keyed by handle, which is also the credential id.
  handles: Readonly<Record<string, EnvHandle>>;
  env?: Readonly<Record<string, string | undefined>>;
}

// A handle whose variable is unset cannot be sealed, so it is not found
// rather than resolved only to fail later; the message names the variable,
// never a value.
export function createSecretsEnv(options: SecretsEnvOptions): Secrets {
  const { crypto, handles, env = process.env } = options;
  return createSecretsFromStore({
    crypto,
    handles,
    read: (handle) => {
      const value = env[handle.env];
      return Promise.resolve(
        value
          ? { ok: true, output: { value, version: handle.version ?? "1" } }
          : failed({
              message: `variable ${handle.env} is not set`,
              code: "not-found",
              retryable: false,
            }),
      );
    },
  });
}
