export function graph({ waves, jobs }) {
  const ascii = [],
    mermaid = ["flowchart LR"];
  waves.forEach((wave, i) => {
    ascii.push("Wave " + (i + 1) + "  " + wave.join(" || "));
    for (const name of wave) {
      const j = jobs.find((j) => j.name === name);
      const label = [
        name,
        j.produces && "produces " + j.produces,
        ...j.consumes.map((a) => "reads " + a),
        ...j.secrets.map((s) => "secret " + s),
        j.approval && "gate " + j.approval,
      ]
        .filter(Boolean)
        .join(" / ");
      mermaid.push(
        "  j_" + name + '["' + label.replace(/[^a-zA-Z0-9 _/.-]/g, "") + '"]',
      );
      for (const dep of j.needs) mermaid.push("  j_" + dep + " --> j_" + name);
    }
  });
  return [...ascii, "", "```mermaid", ...mermaid, "```"].join("\n");
}
// Worst case for the sequential waves, including the worker watchdog's grace,
// plus ten minutes for setup. GitHub-hosted jobs stop at 360 minutes.
function limit(waves, jobs) {
  const byName = new Map(jobs.map((j) => [j.name, j]));
  const worst = (name) => {
    const j = byName.get(name);
    return (j.ms + 3000) * (Number(j.retries) + 1);
  };
  let ms = 0;
  for (const wave of waves) ms += Math.max(...wave.map(worst));
  return Math.min(360, Math.max(30, Math.ceil(ms / 60000) + 10));
}
export function workflow({ fileName, pipeline: p, waves, jobs }) {
  if (
    !p ||
    !/^([\w./-]+)\.ci$/.test(fileName) ||
    fileName.startsWith("/") ||
    fileName.includes("..") ||
    (p.concurrency && !/^[\w.-]+$/.test(p.concurrency))
  )
    throw Error("Expected a pipeline, a safe group and a relative .ci path");
  const branches = p.on
    .filter((x) => x.startsWith("push "))
    .map((x) => x.slice(5));
  return [
    "name: " + JSON.stringify(p.name),
    "on:",
    branches.length && "  push: { branches: " + JSON.stringify(branches) + " }",
    p.on.includes("pull_request") && "  pull_request: {}",
    "permissions: { contents: read }",
    p.concurrency && "concurrency: " + JSON.stringify(p.concurrency),
    "jobs:",
    "  pipeline:",
    "    runs-on: ubuntu-24.04",
    "    timeout-minutes: " + limit(waves, jobs),
    "    steps:",
    "      - uses: actions/checkout@v7",
    "        with: { persist-credentials: false }",
    "      - uses: actions/setup-node@v7",
    "        with: { node-version: 26.15.1 }",
    "      - run: npm ci",
    "      - run: npx --no-install civibe run " + fileName,
  ]
    .filter(Boolean)
    .join("\n");
}
