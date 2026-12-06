# Six jobs, two representations

Compare [monorepo-ci.ci](../../examples/monorepo-ci.ci) with [monorepo.yml](monorepo.yml) and the [generated bridge](shim.yml). Both descriptions run lint, type checks and compiler tests, pack a tarball, probe a temporary HTTP service, inspect the archive and rehearse a gated npm publish offline.

| Representation | Nonblank lines | o200k_base tokens |
| --- | ---: | ---: |
| Handwritten Actions workflow | 73 | 651 |
| Native .ci | 48 | 481 |
| Generated Actions bridge | 17 | 135 |
| .ci and bridge combined | 65 | 616 |

Native authors maintain 25 fewer lines and 170 fewer tokens in this example. Counting the generated bridge reduces the difference to 8 lines and 35 tokens. The bridge has a single runner and checkout. The handwritten baseline uses separate hosted runners and artifact transfer. The baseline omits step caching and requires a maintainer environment with reviewer rules configured in GitHub. The .ci example caches four read jobs and declares an npm binding. Neither example sends a credential or performs a real publish. The baseline is parsed as YAML for measurement. Only the CiVibe pipeline runs in this repository's CI.

## What catches a mistake?

| Mistake | Handwritten baseline | CiVibe before execution |
| --- | --- | --- |
| Misspelled job or dependency cycle | Actions workflow validation can reject the graph | CI1005 or CI1003 locally |
| Misspelled artifact or missing producer dependency | Download can fail at runtime | CI1002 |
| Wrong field in bundle metadata | No metadata type contract | Vibe type error at source line |
| Irreversible step missing a reviewer gate | Requires policy outside the commands | CI1004 when declared irreversible |
| Missing timeout or unbounded retries | Default limits or script logic | CI1007 or CI1008 |
| Wildcard credential host or literal off-host POST | No host binding in the workflow | CI1001 or CI1009 |
| Shell echo of a declared token | Log masking may apply after expansion | CI1009 plus filtered worker environment |

Run `node docs/evidence/measure.mjs` after `npm ci`. It counts nonblank lines and tokenizes the full text including whitespace with gpt-tokenizer 3.4.0. The [recorded measurements](measurements.json) used Node 24.22.2 in a 4-vCPU Cloudflare Sandbox. After 30 warmups, 500 synchronous lowerings of the six-job file took 0.344 ms median and 0.671 ms p95. This includes scanning, validation, scheduling and code generation. Module loading, disk access and `vibe --noEmit` are excluded. No hosted-run speedup is inferred.
