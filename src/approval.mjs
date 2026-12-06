import { Effect, Layer, Schema } from "effect";
import { Workflow } from "effect/workflow";
import { Experimental } from "vibelang-runtime";
const { Human, Durable, Patterns } = Experimental;
export function confirm(gate, approved) {
  const question = Workflow.make("CiApproval", {
    payload: {},
    success: Schema.Boolean,
    error: Human.Failed,
    idempotencyKey: () => gate,
  });
  const layer = Layer.provideMerge(
    question.toLayer(() => Human.confirm(gate, "Authorize " + gate + "?")),
    Durable.memory,
  );
  return Effect.gen(function* () {
    const handle = yield* Durable.spawn(question, {});
    while (!(yield* Durable.waiting(handle.id)).length) yield* Effect.sleep(5);
    if (!approved) return false;
    yield* Human.answer(question, handle.id, gate, true);
    return yield* handle.result;
  }).pipe(Effect.provide(layer), Effect.timeout(5000));
}
