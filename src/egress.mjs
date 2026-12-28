import { Effect, Layer } from "effect";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { Experimental } from "vibelang-runtime";
const { Secrets } = Experimental;
export function redact(value, vault) {
  let text = String(value);
  for (const s of Object.values(vault)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length))
    text = text.replaceAll(s, "[REDACTED]");
  return text;
}
export async function request(
  bindings,
  vault,
  { secret, method, url, body },
  audit,
  transport = fetch,
  signal,
) {
  const binding = bindings.find((b) => b.name === secret);
  if (!binding || !vault[secret]) throw Error("Unavailable credential");
  const layer = Secrets.egress([
    { name: secret, hosts: binding.hosts, methods: binding.methods },
  ]).pipe(
    Layer.provide([
      FetchHttpClient.layer,
      Secrets.fixtures({ [secret]: vault[secret] }),
      Layer.succeed(Secrets.Audit, {
        record: (e) =>
          Effect.sync(() =>
            audit.push({
              outcome: e.outcome,
              host: e.host,
              method: e.method,
              secret,
            }),
          ),
      }),
    ]),
  );
  const send = Effect.gen(function* () {
    const key = yield* Secrets.placeholder(secret);
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.bodyText(
        HttpClientRequest.setHeader(
          HttpClientRequest.make(method)(url),
          "authorization",
          "Bearer " + key,
        ),
        body,
        "application/json",
      ),
    );
    const result = yield* response.text;
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(Error("HTTP " + response.status));
    return redact(result, vault);
  });
  return Effect.runPromise(
    send.pipe(
      Effect.provide(layer),
      Effect.provideService(FetchHttpClient.Fetch, transport),
      Effect.timeout(30000),
    ),
    { signal },
  );
}
import * as HttpClientRequest from "effect/http/HttpClientRequest";
