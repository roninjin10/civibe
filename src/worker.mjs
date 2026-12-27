import { Effect } from "effect";
import { exec } from "node:child_process";
import { createServer } from "node:http";
import { promisify } from "node:util";
const shell = promisify(exec);
const io = (attempt) =>
  Effect.tryPromise({ try: attempt, catch: (e) => Error(e.message) });
let server,
  cleanedUp = false,
  seq = 0;
const replies = new Map();
// The worker leads its own process group, so stop its shells if the parent dies.
if (typeof process.send === "function") {
  const stop = () => process.kill(-process.pid, "SIGKILL");
  process.once("disconnect", stop);
  if (!process.connected) stop();
}
process.on("message", async (message) => {
  if (message.reply) {
    const cb = replies.get(message.reply);
    replies.delete(message.reply);
    cb?.(message);
    return;
  }
  const { module, name, artifacts, ms } = message;
  const log = (value) => process.send({ log: String(value) });
  const ctx = {
    artifacts,
    log,
    shell: (command) =>
      io(async (signal) => {
        const { stdout, stderr } = await shell(command, {
          signal,
          env: { PATH: process.env.PATH, LANG: "C.UTF-8" },
          maxBuffer: 4 * 1024 * 1024,
        }).catch((e) => {
          if (e.stdout || e.stderr) log((e.stdout ?? "") + (e.stderr ?? ""));
          throw e;
        });
        if (stdout || stderr) log(stdout + stderr);
        return stdout;
      }),
    serve: () =>
      io(
        () =>
          new Promise((resolve, reject) => {
            if (server) return reject(Error("Service already active"));
            server = createServer((_, res) => res.end("ok"));
            server
              .on("error", reject)
              .listen(0, "127.0.0.1", () =>
                resolve("http://127.0.0.1:" + server.address().port),
              );
          }),
      ),
    close: () =>
      Effect.promise(
        () =>
          new Promise((resolve) => {
            if (!server) return resolve();
            server.close(() => {
              cleanedUp = true;
              server = undefined;
              resolve();
            });
          }),
      ),
    request: (secret, method, url, body) =>
      io(
        () =>
          new Promise((resolve, reject) => {
            const id = ++seq;
            replies.set(id, (r) =>
              r.error ? reject(Error(r.error)) : resolve(r.result),
            );
            process.send({ id, secret, method, url, body });
          }),
      ),
  };
  let result;
  try {
    const mod = await import(module);
    const value = await Effect.runPromise(
      Effect.scoped(Effect.timeout(mod["ci_" + name](ctx), ms)),
    );
    result = { value };
  } catch (error) {
    result = { error: String(error) };
  }
  process.send({ done: true, ...result, cleanedUp }, () => process.exit(0));
});
