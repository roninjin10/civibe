import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { cache, digest } from "../src/cache.mjs";

const root = fs.mkdtempSync(".civibe-history-");
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const replaySeed = process.env.CIVIBE_HISTORY_SEED;
const seeds = replaySeed ? [Number(replaySeed)] : [1, 2, 3, 4, 5, 6];
const STEPS = 48;
const NAMES = ["a", "b", "nested/c"];
// Every history runs each kind once in this order, then picks at random.
const KINDS =
  "rewrite edit move revise retitle remove checkout tamper drop stray wipe".split(" ");

function readTree(dir) {
  if (!fs.existsSync(dir)) return {};
  const names = fs.readdirSync(dir, { recursive: true });
  const files = names.filter((n) => fs.statSync(join(dir, n)).isFile());
  return Object.fromEntries(
    files.map((n) => [n, fs.readFileSync(join(dir, n), "utf8")]),
  );
}
function replaceTree(dir, tree) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(tree)) {
    fs.mkdirSync(dirname(join(dir, name)), { recursive: true });
    fs.writeFileSync(join(dir, name), text);
  }
}
function generator(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
// The model: what a clean checkout would build, from memory alone.
function fresh({ inputs, revision, title }) {
  const names = Object.keys(inputs).sort();
  const lib = { "index.txt": names.join() };
  for (const n of names) lib[n + ".out"] = revision + inputs[n];
  const lines = Object.keys(lib).sort().map((n) => n + ":" + lib[n]);
  const text = [title, ...lines].join("\n");
  const id = JSON.stringify([revision, names.map((n) => [n, inputs[n]])]);
  return {
    lib: { id, tree: lib, value: { count: names.length } },
    pack: {
      id: JSON.stringify([id, title]),
      tree: { "bundle.txt": text },
      value: { length: text.length },
    },
  };
}
// The producers: the same build, reading only what is on disk.
const producers = {
  lib(dir, revision) {
    const inputs = Object.entries(readTree(dir + "/in"));
    const index = inputs.map(([n]) => n).sort().join();
    const compiled = inputs.map(([n, text]) => [n + ".out", revision + text]);
    replaceTree(dir + "/lib", {
      "index.txt": index,
      ...Object.fromEntries(compiled),
    });
    return { count: inputs.length };
  },
  pack(dir) {
    const lib = readTree(dir + "/lib");
    let text = fs.readFileSync(dir + "/title", "utf8");
    for (const n of Object.keys(lib).sort()) text += "\n" + n + ":" + lib[n];
    replaceTree(dir + "/pack", { "bundle.txt": text });
    return { length: text.length };
  },
};

function replay(seed) {
  const dir = `${root}/${seed}`;
  const next = generator(seed);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const past = [];
  const history = [];
  const receipts = { lib: new Map(), pack: new Map() };
  const seen = { hit: 0, cold: 0, declined: 0 };
  let state = { inputs: { a: "0", "nested/c": "1" }, revision: "r0", title: "t0" };

  function mutate(kind) {
    const name = pick(NAMES);
    const stage = pick(["lib", "pack"]);
    const output = join(dir, stage, pick(Object.keys(readTree(`${dir}/${stage}`))) ?? "");
    const inputs = { ...state.inputs };
    const flip = (s) => s[0] + (1 - Number(s[1]));
    if (kind === "edit") inputs[name] = pick(["0", "1"]);
    if (kind === "remove") delete inputs[name];
    if (kind === "move" && name in inputs) {
      const text = inputs[name];
      delete inputs[name];
      inputs[pick(NAMES.filter((n) => n !== name))] = text;
    }
    state = { ...state, inputs };
    if (kind === "revise") state.revision = flip(state.revision);
    if (kind === "retitle") state.title = flip(state.title);
    if (kind === "checkout") state = pick(past);
    if (kind === "tamper") fs.writeFileSync(output, "tampered");
    if (kind === "drop") fs.rmSync(output);
    if (kind === "stray") fs.writeFileSync(`${dir}/${stage}/stray.txt`, "stray");
    if (kind === "wipe") fs.rmSync(`${dir}/${stage}`, { recursive: true });
    const onOutput = ["tamper", "drop", "stray", "wipe"].includes(kind);
    history.push({ kind, ...(onOutput ? { stage, output } : { state }) });
    past.push(state);
  }

  function build(stage, inputGlob, upstream) {
    const want = fresh(state)[stage];
    const out = `${dir}/${stage}`;
    const before = readTree(out);
    const known = receipts[stage].has(want.id);
    const restorable = Object.keys(before).every((n) => n in want.tree);
    const m = {
      source: state.revision,
      artifacts: [{ name: stage, path: out + "/**" }],
    };
    const j = { name: stage, produces: stage, cache: [inputGlob] };
    const c = cache(dir + "/cache", m, j, upstream);
    const hit = c.load();
    assert.equal(Boolean(hit), known && restorable, stage + " cache decision");
    if (!hit) assert.deepEqual(readTree(out), before);
    const value = hit ? hit.value : producers[stage](dir, state.revision);
    // Same identity run.mjs hands to dependents for a hit or a build.
    const receipt = hit
      ? digest(JSON.stringify([c.key, hit.value, hit.files]))
      : c.save(value);
    assert.deepEqual(value, want.value);
    assert.deepEqual(readTree(out), want.tree);
    if (known) assert.equal(receipt, receipts[stage].get(want.id));
    receipts[stage].set(want.id, receipt);
    seen[hit ? "hit" : known ? "declined" : "cold"]++;
    return receipt;
  }

  try {
    for (let step = 0; step < STEPS; step++) {
      mutate(KINDS[step] ?? pick(KINDS));
      replaceTree(dir + "/in", state.inputs);
      fs.writeFileSync(dir + "/title", state.title);
      const lib = build("lib", dir + "/in/**", []);
      build("pack", dir + "/title", [lib]);
    }
    for (const [outcome, count] of Object.entries(seen))
      assert.ok(count > 0, "history never reached outcome: " + outcome);
  } catch (cause) {
    const command = `CIVIBE_HISTORY_SEED=${seed} node --test test/history.test.mjs`;
    const log = history.map((h, i) => i + " " + JSON.stringify(h)).join("\n");
    throw new Error(`Replay with ${command}\n${log}`, { cause });
  }
}

for (const seed of seeds)
  test(`cached history matches fresh builds, seed ${seed}`, () => replay(seed));
