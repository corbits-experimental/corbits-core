import { scripted } from "@corbits-experimental/core/testing";
import { worker } from "../../index.ts";
import { claim } from "./claims.ts";

const { HUB = "", TOKEN = "" } = process.env;
await worker({
  hub: HUB,
  token: TOKEN,
  uses: [claim],
  lease: "2s",
  inference: scripted(() => "A claim."),
}).stopped;
