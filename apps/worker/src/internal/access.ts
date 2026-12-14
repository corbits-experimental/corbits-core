import { readFileSync } from "node:fs";
import { createAccessCedar } from "@corbits-experimental/core-adapter-access-cedar";
import {
  createAccessGrants,
  type AccessRule as GrantRule,
} from "@corbits-experimental/core-adapter-access-grants";
import { createAccessOpenfga } from "@corbits-experimental/core-adapter-access-openfga";
import {
  createAccessStatic,
  type AccessRule,
} from "@corbits-experimental/core-adapter-access-static";
import type { Access } from "@corbits-experimental/core-protocol";
import { required, type Env } from "@corbits-experimental/core-adapter-kit";
import { jsonOf, optional, type Choices } from "./env.ts";

// Added after ACCESS_RULES when ACCESS_ALLOW_ALL=1, so what no rule matches
// is allowed rather than denied.
const ALLOW_ALL: AccessRule = { action: "*", resource: "*", decision: "allow" };

// A static policy with no rules would refuse every request a director makes,
// which is never what a deployer meant, so the worker refuses to start with
// one unless ACCESS_ALLOW_ALL=1 says to allow everything.
function staticAccess(env: Env): Access {
  const rules = jsonOf<AccessRule[]>(env, "ACCESS_RULES", []);
  const allowAll = env["ACCESS_ALLOW_ALL"] === "1";
  if (rules.length === 0 && !allowAll) {
    throw new Error(
      "ACCESS=static needs ACCESS_RULES, or ACCESS_ALLOW_ALL=1 to allow everything",
    );
  }
  return createAccessStatic({
    rules: allowAll ? [...rules, ALLOW_ALL] : rules,
  });
}

export const ACCESS: Choices<Access> = {
  static: ({ env }) => staticAccess(env),
  grants: ({ env }) =>
    createAccessGrants({
      rules: jsonOf<GrantRule[]>(env, "ACCESS_GRANTS", []),
    }),
  cedar: ({ env }) =>
    createAccessCedar({
      policies: readFileSync(required(env, "ACCESS_POLICIES"), "utf8"),
    }),
  openfga: ({ env }) =>
    createAccessOpenfga({
      apiUrl: required(env, "OPENFGA_API_URL"),
      storeId: required(env, "OPENFGA_STORE_ID"),
      ...optional(
        env,
        "OPENFGA_AUTHORIZATION_MODEL_ID",
        "authorizationModelId",
      ),
      ...optional(env, "OPENFGA_API_TOKEN", "token"),
      ...optional(env, "OPENFGA_RELATION", "relation"),
      ...optional(env, "OPENFGA_ASK_RELATION", "askRelation"),
    }),
};
