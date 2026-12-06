import test from "node:test";
import assert from "node:assert/strict";
import { request, redact } from "../src/egress.mjs";
test("bound POST substitutes only at transport and scrubs reflected bytes", async () => {
  const secret = "NPM_TOKEN",
    vault = { NPM_TOKEN: "ci-canary-example-123456789" },
    audit = [],
    seen = [];
  const send = (url, method = "POST") =>
    request(
      [{ name: secret, hosts: ["registry.npmjs.org"], methods: ["POST"] }],
      vault,
      { secret, method, url, body: "{}" },
      audit,
      async (url, options) => {
        const header = new Headers(options.headers).get("authorization");
        seen.push([String(url), header, options.redirect]);
        return new Response(header);
      },
    );
  const url = "https://registry.npmjs.org/test";
  const reply = await send(url);
  assert.ok(!reply.includes(vault.NPM_TOKEN));
  assert.equal(redact("echo " + vault.NPM_TOKEN, vault), "echo [REDACTED]");
  await assert.rejects(send("https://evil.example/test"));
  await assert.rejects(send("http://registry.npmjs.org/test"));
  await assert.rejects(send(url, "PUT"));
  assert.deepEqual(seen, [[url, "Bearer " + vault.NPM_TOKEN, "manual"]]);
  assert.equal(audit.length, 4);
});
