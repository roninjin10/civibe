import fs from "node:fs";
import { resolve, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { analyze, schedule } from "./compiler.mjs";
export function read(fileName) {
  const m = analyze({ fileName, source: fs.readFileSync(fileName, "utf8") });
  if (m.diagnostics.length)
    throw Error(
      m.diagnostics
        .map((d) => `${fileName}(${d.line},${d.column}): ${d.code} ${d.message}`)
        .join("\n"),
    );
  return m;
}
export function check(fileNames) {
  const modules = [];
  const errors = [];
  for (const fileName of fileNames) {
    try {
      modules.push(read(fileName));
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, errors.map((e) => e.message).join("\n"));
  compile(modules);
}
export const cleanEnv = () => ({ PATH: process.env.PATH, LANG: "C.UTF-8" });
export function compile(mods, emit = false) {
  const dir = fs.mkdtempSync(resolve(".civibe-")),
    files = [],
    out = join(dir, "out");
  const dispose = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    for (const m of mods) {
      const f = resolve(m.fileName + ".vibe");
      fs.writeFileSync(f, m.code, { flag: "wx" });
      files.push(f);
    }
    // Compile the trusted wave driver independently. Only workers import user modules.
    const driver = join(dir, "driver.vibe");
    fs.writeFileSync(driver, schedule(mods[0].waves));
    const config = join(dir, "tsconfig.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        compilerOptions: {
          target: "ES2023",
          module: "NodeNext",
          strict: true,
          skipLibCheck: true,
          rootDir: resolve("."),
          outDir: out,
          noEmitOnError: true,
          types: ["node"],
          typeRoots: [
            dirname(
              dirname(
                fileURLToPath(import.meta.resolve("@types/node/package.json")),
              ),
            ),
          ],
        },
        files: [...files, driver],
        vibe: { sidecarDir: "types", experimental: ["builtins"] },
      }),
    );
    const exe = join(
      dirname(fileURLToPath(import.meta.resolve("vibelang/package.json"))),
      "bin/vibelang",
    );
    const r = spawnSync(
      exe,
      ["-p", config, "--pretty", "false", ...(emit ? [] : ["--noEmit"])],
      { env: cleanEnv(), encoding: "utf8" },
    );
    if (r.error) throw r.error;
    if (r.signal) throw Error("vibe terminated by " + r.signal);
    if (r.status !== 0)
      throw Error(
        (r.stdout + r.stderr)
          .split("\n")
          .filter((line) => !line.includes("warning EK4833"))
          .join("\n")
          .replace(
            /([^\n]+?\.ci)\.vibe\((\d+),(\d+)\)/g,
            (_, path, line, col) => {
              const m = mods.find((m) => resolve(m.fileName) === resolve(path));
              const segment = m?.segments.find(
                ({ lowered: p }) =>
                  p.line === +line &&
                  p.column <= +col &&
                  +col < p.column + p.length,
              );
              const column = segment
                ? +col + segment.source.column - segment.lowered.column
                : col;
              return path + "(" + line + "," + column + ")";
            },
          )
          .trim() || "vibe failed",
      );
    const js = (f) => join(out, relative(".", f).replace(/\.vibe$/, ".js"));
    return { driver: js(driver), module: js(files[0]), dispose };
  } catch (e) {
    dispose();
    throw e;
  } finally {
    for (const f of files) fs.unlinkSync(f);
    if (!emit) dispose();
  }
}
