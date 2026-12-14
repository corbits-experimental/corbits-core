// The billing sidecar of secrets.test.ts, run as its own process by the
// subprocess isolation adapter: the kit's `runSidecar` with one tool, which
// reads the API key delivered to it and calls the billing API with it.
import { runSidecar } from "@corbits-experimental/core-adapter-kit";

await runSidecar({
  tools: [
    {
      name: "invoices",
      description: "",
      inputSchema: {},
      handler: async (_args, { credential, signal }) => {
        const key = credential("apiKey");
        if (key === undefined) throw new Error("no API key was delivered");
        const url = `${process.env["BILLING_URL"]}/invoices`;
        const headers = { authorization: `Bearer ${key}` };
        const response = await fetch(url, { headers, signal });
        if (!response.ok) throw new Error(`billing API: ${response.status}`);
        return response.text();
      },
    },
  ],
});
