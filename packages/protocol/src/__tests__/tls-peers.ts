import { afterAll } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import type { CertificateGiven } from "../conformance/fixtures.ts";

// transport/handshakes.jsonl: certificates made with openssl, so the rows
// run where it is installed.
export const openssl = Bun.which("openssl");
const dir = mkdtempSync(`${tmpdir()}/transport-`);
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(...args: string[]): void {
  const done = Bun.spawnSync(["openssl", ...args], { cwd: dir });
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
}

export interface Pem {
  readonly cert: string;
  readonly key: string;
}

export function authority(name: string): Pem {
  run(
    "ecparam",
    "-name",
    "prime256v1",
    "-genkey",
    "-noout",
    "-out",
    `${name}.key`,
  );
  run(
    "req",
    "-x509",
    "-new",
    "-key",
    `${name}.key`,
    "-out",
    `${name}.pem`,
    "-days",
    "1",
    "-subj",
    `/CN=${name}`,
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
  );
  return {
    cert: readFileSync(`${dir}/${name}.pem`, "utf8"),
    key: readFileSync(`${dir}/${name}.key`, "utf8"),
  };
}

function leaf(name: string, by: string, host: string): Pem {
  run(
    "ecparam",
    "-name",
    "prime256v1",
    "-genkey",
    "-noout",
    "-out",
    `${name}.key`,
  );
  run(
    "req",
    "-new",
    "-key",
    `${name}.key`,
    "-out",
    `${name}.csr`,
    "-subj",
    `/CN=${host}`,
  );
  writeFileSync(`${dir}/${name}.ext`, `subjectAltName=DNS:${host}\n`);
  run(
    "x509",
    "-req",
    "-in",
    `${name}.csr`,
    "-CA",
    `${by}.pem`,
    "-CAkey",
    `${by}.key`,
    "-CAcreateserial",
    "-out",
    `${name}.pem`,
    "-days",
    "1",
    "-extfile",
    `${name}.ext`,
  );
  return {
    cert: readFileSync(`${dir}/${name}.pem`, "utf8"),
    key: readFileSync(`${dir}/${name}.key`, "utf8"),
  };
}

export async function pinOf({ cert }: Pem): Promise<string> {
  const { createHash, X509Certificate } = await import("node:crypto");
  const spki = new X509Certificate(cert).publicKey.export({
    type: "spki",
    format: "der",
  });
  return `sha256/${createHash("sha256").update(spki).digest("base64")}`;
}

// The certificates the rows name, each minted once, by issuer and host.
const minted = new Map<string, Pem>();
export function certificate({ issuer, host }: CertificateGiven): Pem {
  const name = `${issuer}-${host}`;
  const held = minted.get(name) ?? leaf(name, issuer, host);
  minted.set(name, held);
  return held;
}

// A peer that speaks TLS 1.1 at most, which Bun.serve cannot be told to be.
export async function oldPeer(
  tls: Pem,
  seen: string[],
): Promise<{ readonly server: Server; readonly port: number }> {
  const server = createServer(
    { ...tls, minVersion: "TLSv1", maxVersion: "TLSv1.1" },
    (request, response) => {
      seen.push(request.headers.authorization ?? "");
      response.end("0");
    },
  );
  await new Promise<void>((resolve) => {
    server.listen(0, "localhost", resolve);
  });
  return { server, port: (server.address() as AddressInfo).port };
}
