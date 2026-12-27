# Execution evidence

Reproduce on Linux with Node 26.15.1, npm and curl using `npm ci && npm run check && npm test`. The [hosted runs](https://github.com/roninjin10/civibe/actions/workflows/ci.yml) repeat the checks and exercise the examples. All development runs used ephemeral Cloudflare Sandboxes.

| Proof | Observation | Source |
| --- | --- | --- |
| Independent jobs overlap | 1,236 ms wave vs 2,263 ms summed job time in sandbox 099fb920ab5e54275177d5a1. The consumer began after both jobs finished. | [Runtime tests](../../test/runtime.test.mjs) |
| Content-addressed cache | Warm attempts [0, 0, 0]. Deleted file restored. Changing one input reran its producer and dependent only. | Runtime tests |
| Approval and egress | Missing approval blocked the worker. Approval made one request with a synthetic canary. A fake Fetch transport observed the Bearer header on the allowed HTTPS POST. Unauthorized host, plaintext and PUT never reached transport. | [Egress tests](../../test/secrets.test.mjs) |
| Failure cleanup | A loopback server answered curl. The job failed, two log finalizers ran in reverse order, close completed and a second connection failed. | Runtime tests |
| Source mapping | TS2322 reached line 4 of bad-type.ci. Inline generated prefixes mapped back to line 4, column 50. Negative fixtures cover CI1001 through CI1009. | [Compiler tests](../../test/compiler.test.mjs) |
| Local control plane | Successful rollout wrote v2. Forced smoke failure restored the v1 canary and skipped rollout. Higher priority hotfix landed before docs. | [CI commands](../../.github/workflows/ci.yml) |

See [measurements](measurements.json) and the [comparison](comparison.md) for reproducible LOC, token and lowering metrics. Job timings vary by runner. The registry, cloud and merge demonstrations deliberately avoid external writes.
