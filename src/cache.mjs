import fs from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { resolve, dirname, join, relative } from "node:path";
export const digest = (data) => createHash("sha256").update(data).digest("hex");
function safe(path) {
  const rel = relative(".", resolve(path));
  if (rel.startsWith("..") || rel.split("/").includes(".git"))
    throw Error("Unsafe cache path");
  for (let p = resolve(path); p !== resolve("."); p = dirname(p))
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Symlinks unsupported in cache");
  return rel;
}
function paths(patterns) {
  return [...new Set(fs.globSync(patterns))]
    .sort()
    .map(safe)
    .filter((p) => fs.statSync(p).isFile());
}
function files(patterns) {
  return paths(patterns).map((p) => [
    p,
    digest(fs.readFileSync(p)),
    fs.statSync(p).mode & 0o777,
  ]);
}
function put(path, bytes, mode) {
  fs.mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + randomUUID();
  fs.writeFileSync(tmp, bytes);
  if (mode !== undefined) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, path);
}
export function cache(dir, m, j, upstream) {
  const key = digest(
    JSON.stringify([
      "civibe-cache-v2",
      process.version,
      process.platform,
      process.arch,
      m.source,
      j.name,
      upstream,
      files(j.cache || []),
    ]),
  );
  const receipt = (value, outputs) =>
    digest(JSON.stringify([key, value, outputs]));
  const path = join(dir, key + ".json");
  const artifact = m.artifacts.find((a) => a.name === j.produces);
  return {
    key,
    load() {
      if (!j.cache || !fs.existsSync(path)) return;
      const entry = JSON.parse(fs.readFileSync(path));
      if (artifact) {
        // Only the producer knows which files it may replace or remove.
        // Rebuild before writing anything if restoring would mix two outputs.
        const declared = new Set(entry.files.map(([p]) => p));
        if (paths([artifact.path]).some((p) => !declared.has(p))) return;
      }
      for (const [p, hash, mode] of entry.files) {
        if (
          !artifact ||
          !requireMatch(safe(p), artifact.path) ||
          !Number.isInteger(mode) ||
          mode < 0 ||
          mode > 0o777 ||
          !/^[a-f0-9]{64}$/.test(hash)
        )
          throw Error("Invalid cache manifest");
        const bytes = fs.readFileSync(join(dir, hash));
        if (digest(bytes) !== hash) throw Error("Corrupt artifact");
        put(p, bytes, mode);
      }
      return { ...entry, receipt: receipt(entry.value, entry.files) };
    },
    save(value) {
      const outputs = artifact ? files([artifact.path]) : [];
      if (artifact && (!outputs.length || value === undefined))
        throw Error("Missing artifact " + artifact.name);
      if (j.cache) {
        for (const [p, h] of outputs) put(join(dir, h), fs.readFileSync(p));
        put(path, JSON.stringify({ files: outputs, value }));
      }
      return receipt(value, outputs);
    },
  };
}
import { matchesGlob as requireMatch } from "node:path";
