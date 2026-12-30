import { ts } from "./typescript.cjs";
import * as Secrets from "vibelang-runtime/experimental/Secrets";
const ident = /^[A-Za-z_]\w*$/;
const fields = {
  job: "needs consumes produces secrets timeout retries cache tier approval run",
  artifact: "type path",
  secret: "hosts methods",
  pipeline: "on concurrency jobs",
};
// `++` and `--` are left out: before a slash they can only be postfix.
const operator =
  /^(?!\+\+$|--$)(?:[-+*%&|^~<>=?:,;([{]+|\/=?|!==?|\.{3})$/;
const operatorWord =
  /^(?:return|throw|case|default|do|else|typeof|void|delete|new|in|instanceof|await|yield)$/;
const headerWord = /^(?:if|while|for|with)$/;
// A slash after } can start a statement or divide an object. After >
// it can follow a comparison or a type assertion. Ask the TypeScript
// parser once per source, and only if we encounter an ambiguous slash.
function regexOffsets(source) {
  const file = ts.createSourceFile("input.ts", source, ts.ScriptTarget.Latest);
  const offsets = new Set();
  const pending = [file];
  while (pending.length) {
    const node = pending.pop();
    if (ts.isRegularExpressionLiteral(node)) offsets.add(node.getStart(file));
    else ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return offsets;
}

function scan(source) {
  let regexes;
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.Standard,
    source,
  );
  const tokens = [],
    templates = [],
    parens = [];
  let depth = 0,
    operand = true,
    member = false,
    header = null;
  for (
    let k = scanner.scan();
    k !== ts.SyntaxKind.EndOfFileToken;
    k = scanner.scan()
  ) {
    if (k === ts.SyntaxKind.SlashToken || k === ts.SyntaxKind.SlashEqualsToken) {
      const previous = tokens.at(-1)?.raw;
      const ambiguous = previous === "}" || previous === ">";
      const startsRegex = ambiguous
        ? (regexes ??= regexOffsets(source)).has(scanner.getTokenPos())
        : operand;
      if (startsRegex) k = scanner.reScanSlashToken();
    }
    if (k === ts.SyntaxKind.CloseBraceToken && templates.at(-1) === depth) {
      templates.pop();
      k = scanner.reScanTemplateToken(false);
    }
    const substitution =
      k === ts.SyntaxKind.TemplateHead || k === ts.SyntaxKind.TemplateMiddle;
    if (substitution) templates.push(depth);
    const raw = scanner.getTokenText();
    if (raw === "{") depth++;
    if (raw === "}") depth--;
    tokens.push({
      raw,
      start: scanner.getTokenPos(),
      end: scanner.getTextPos(),
      value: k === ts.SyntaxKind.StringLiteral ? scanner.getTokenValue() : raw,
    });
    if (raw === "(") parens.push(header);
    // `if (x) /re/` starts a statement; `f(x) / 2` divides.
    if (raw === ")") operand = !!parens.pop();
    // A postfix assertion must be on the same line as its operand.
    else if (raw === "!") operand = operand || scanner.hasPrecedingLineBreak();
    else {
      // In "for (const of of /re/...)", only the second of is a separator.
      const separator =
        raw === "of" &&
        parens.at(-1) === "for" &&
        !operand &&
        !["const", "let", "var"].includes(tokens.at(-2)?.raw);
      operand =
        substitution ||
        operator.test(raw) ||
        // After `.` or `?.` a keyword is only a property name.
        (!member && (operatorWord.test(raw) || separator));
    }
    // `for await (` is still a control header.
    if (header !== "for" || raw !== "await")
      header = !member && headerWord.test(raw) ? raw : null;
    member = raw === "." || raw === "?.";
  }
  return tokens;
}
export function schedule(waves) {
  return (
    "export effect function ciSchedule(step: (name: string) => Effect.Effect<void>) { " +
    waves
      .map(
        (w) =>
          "try.all [" +
          w.map((n) => "step(" + JSON.stringify(n) + ")").join(", ") +
          "];",
      )
      .join(" ") +
    " }"
  );
}
export function analyze({ source, fileName }) {
  const tokens = scan(source),
    diagnostics = [],
    segments = [],
    declarations = [],
    names = new Map();
  const lines = [0];
  for (const m of source.matchAll(/\n/g)) lines.push(m.index + 1);
  function pos(offset) {
    let i = 0,
      h = lines.length;
    while (i + 1 < h) {
      let mid = (i + h) >> 1;
      if (lines[mid] <= offset) i = mid;
      else h = mid;
    }
    return { line: i + 1, column: offset - lines[i] + 1 };
  }
  const issue = (code, t, message) =>
    diagnostics.push({
      ...pos(t?.start ?? source.length),
      code: "CI" + code,
      message,
    });
  let i = 0,
    depth = 0;
  const peek = (j = 0) => tokens[i + j]?.raw;
  function take(expected) {
    const t = tokens[i++];
    if (!t || (expected && t.raw !== expected))
      throw Error("Expected " + (expected || "value"));
    return t;
  }
  function group(open, close) {
    const start = take(open);
    let level = 1,
      end;
    while (level) {
      end = take();
      if (end.raw === open) level++;
      if (end.raw === close) level--;
    }
    return { start, end, body: source.slice(start.end, end.start) };
  }
  try {
    while (i < tokens.length) {
      const start = tokens[i];
      if (
        depth ||
        !Object.hasOwn(fields, peek()) ||
        !ident.test(peek(1) || "") ||
        peek(2) !== "{" ||
        source.slice(lines[pos(start.start).line - 1], start.start).trim()
      ) {
        if (peek() === "{") depth++;
        if (peek() === "}") depth--;
        i++;
        continue;
      }
      const kind = take().raw,
        name = take().raw,
        d = {
          kind,
          name,
          start,
          at: {},
          needs: [],
          consumes: [],
          secrets: [],
          tier: "read",
          retries: "0",
        };
      if (names.has(name)) issue(1006, start, "Duplicate declaration " + name);
      names.set(name, d);
      declarations.push(d);
      take("{");
      while (peek() !== "}") {
        const key = take(),
          k = key.raw;
        if (!fields[kind].split(" ").includes(k) || Object.hasOwn(d.at, k))
          throw Error("Unknown or repeated " + kind + " field " + k);
        d.at[k] = key;
        if (k === "run") {
          take("(");
          take("ctx");
          take(")");
          d.run = group("{", "}");
        } else if (k === "type") {
          if (peek() === "schema") {
            take();
            d.schema = group("{", "}");
            d.type = d.schema.body;
          } else {
            d.alias = take().raw;
            if (!ident.test(d.alias)) throw Error("Expected type name");
          }
        } else if (
          [
            "needs",
            "consumes",
            "secrets",
            "hosts",
            "methods",
            "cache",
            "jobs",
            "on",
          ].includes(k)
        ) {
          if (k === "cache") take("key");
          take("[");
          d[k] = [];
          while (peek() !== "]") {
            let value = take().value;
            if (k === "on" && value === "push") value += " " + take().value;
            d[k].push(value);
            if (peek() !== "]") take(",");
          }
          take("]");
        } else d[k] = take().value;
        if (peek() === ";") take();
      }
      d.end = take("}");
    }
  } catch (e) {
    issue(1010, tokens[i - 1], e.message);
    return { diagnostics, code: source, segments };
  }
  const of = (k) => declarations.filter((d) => d.kind === k);
  const jobs = of("job"),
    secrets = of("secret"),
    artifacts = of("artifact"),
    [pipeline] = of("pipeline");
  const known = (n, k) => names.get(n)?.kind === k;
  for (const d of secrets) {
    if (
      !d.hosts?.length ||
      d.hosts.some((h) => !Secrets.isHost(h) || h.includes("*")) ||
      !d.methods?.length ||
      d.methods.some((m) => !Secrets.methods.includes(m))
    )
      issue(1001, d.start, "Expected exact HTTPS hostnames and HTTP methods");
    const dangerous = new RegExp(
      "\\$\\{?" +
        d.name +
        '\\b|\\b(?:env|env\\.get)\\s*(?:\\.|\\[|\\()\\s*["\\x27]?' +
        d.name +
        "\\b|%" +
        d.name +
        "%",
      "g",
    );
    for (const m of source.matchAll(dangerous))
      issue(
        1009,
        { start: m.index },
        "Forbidden shell/environment access to " + d.name,
      );
  }
  for (const d of artifacts)
    if (
      !(d.type || d.alias) ||
      !d.path ||
      d.path.startsWith("/") ||
      d.path.split("/").includes("..")
    )
      issue(1002, d.start, "Artifact needs a type and relative path");
  const producers = new Map();
  for (const j of jobs) {
    if (j.run) {
      const calls =
        /\bctx\s*\.\s*request\s*\(\s*["'](\w+)["']\s*,\s*["'](\w+)["']\s*,\s*["']([^"']+)["']\s*,/g;
      for (const m of j.run.body.matchAll(calls)) {
        const [, key, method, url] = m,
          binding = names.get(key),
          at = { start: j.run.start.end + m.index };
        if (!known(key, "secret") || !j.secrets.includes(key))
          issue(1005, at, "Job lacks secret " + key);
        else {
          let target;
          try {
            target = new URL(url);
          } catch {}
          if (
            !target ||
            target.protocol !== "https:" ||
            target.username ||
            target.password ||
            target.port ||
            !binding.hosts?.includes(target.hostname) ||
            !binding.methods?.includes(method)
          )
            issue(1009, at, "Secret request outside binding for " + key);
        }
      }
    }
    for (const [k, kind] of [
      ["needs", "job"],
      ["secrets", "secret"],
    ])
      for (const n of j[k])
        if (!known(n, kind)) issue(1005, j.at[k], "Unknown " + kind + " " + n);
    const m = /^([1-9]\d*) (ms|milliseconds?|seconds?|minutes?|hours?)$/.exec(
      j.timeout,
    );
    j.ms = m
      ? Number(m[1]) *
        (m[2].startsWith("minute")
          ? 60000
          : m[2].startsWith("hour")
            ? 3600000
            : m[2].startsWith("second")
              ? 1000
              : 1)
      : 0;
    if (!j.ms || j.ms > 21600000)
      issue(
        1007,
        j.at.timeout || j.start,
        "Timeout must be positive and at most 6 hours",
      );
    if (!/^(?:[0-9]|10)$/.test(j.retries))
      issue(1008, j.at.retries, "Retries must be 0..10");
    if (!["read", "write", "irreversible"].includes(j.tier) || !j.run)
      issue(1010, j.start, "Expected valid tier and run(ctx)");
    if ((j.tier === "irreversible" || j.at.approval) && !j.approval?.trim())
      issue(1004, j.start, "Irreversible job requires approval");
    if (
      j.cache &&
      (!j.cache.length || j.tier !== "read" || j.approval || j.secrets.length)
    )
      issue(
        1010,
        j.at.cache,
        "Cache requires inputs and an ungated read job without secrets",
      );
    if (j.produces) {
      if (!known(j.produces, "artifact") || producers.has(j.produces))
        issue(
          1002,
          j.at.produces,
          "Invalid or duplicate producer for " + j.produces,
        );
      producers.set(j.produces, j.name);
    }
  }
  const ancestors = new Map(),
    stack = [];
  function visit(j) {
    if (ancestors.has(j.name)) return ancestors.get(j.name);
    stack.push(j.name);
    const deps = new Set();
    for (const n of j.needs) {
      if (stack.includes(n)) {
        issue(
          1003,
          j.at.needs,
          [...stack.slice(stack.indexOf(n)), n].join(" -> "),
        );
        continue;
      }
      if (known(n, "job")) {
        deps.add(n);
        for (const a of visit(names.get(n))) deps.add(a);
      }
    }
    stack.pop();
    ancestors.set(j.name, deps);
    return deps;
  }
  for (const j of jobs)
    for (const a of j.consumes)
      if (!known(a, "artifact") || !visit(j).has(producers.get(a)))
        issue(1002, j.at.consumes, "Missing dependency on producer of " + a);
  for (const j of jobs) visit(j);
  const waves = [],
    done = new Set();
  if (pipeline) {
    const selected = new Set(pipeline.jobs);
    if (
      of("pipeline").length !== 1 ||
      !selected.size ||
      selected.size !== pipeline.jobs.length ||
      !pipeline.on?.length ||
      pipeline.on.some((x) => !/^push [\w./-]+$|^pull_request$/.test(x))
    )
      issue(
        1010,
        pipeline.start,
        "Expected one pipeline with events and unique jobs",
      );
    for (const n of selected)
      if (
        !known(n, "job") ||
        names.get(n).needs.some((dep) => !selected.has(dep))
      )
        issue(
          1005,
          pipeline.at.jobs,
          "Unknown job or omitted dependency for " + n,
        );
    while (done.size < selected.size) {
      const wave = [...selected].filter(
        (n) =>
          !done.has(n) &&
          known(n, "job") &&
          names.get(n).needs.every((x) => done.has(x)),
      );
      if (!wave.length) break;
      waves.push(wave);
      wave.forEach((n) => done.add(n));
    }
  }
  if (diagnostics.length) return { diagnostics, code: source, segments };
  let code = "",
    cursor = 0,
    column = 1;
  function append(s) {
    code += s;
    column = s.includes("\n")
      ? s.length - s.lastIndexOf("\n")
      : column + s.length;
  }
  function copy(to) {
    for (const part of source.slice(cursor, to).split(/(?<=\n)/)) {
      const length = part.replace(/\r?\n$/, "").length,
        p = pos(cursor);
      if (length)
        segments.push({
          source: { ...p, length },
          lowered: { line: p.line, column, length },
        });
      append(part);
      cursor += part.length;
    }
  }
  function replace(to, s) {
    append(s + source.slice(cursor, to).replace(/[^\r\n]/g, ""));
    cursor = to;
  }
  for (const d of declarations) {
    copy(d.start.start);
    if (d.kind === "job") {
      const ctx =
        "readonly artifacts: {" +
        d.consumes.map((a) => "readonly " + a + ": " + a).join(";") +
        "}; log(message:string):void; shell(command:string):Effect.Effect<string,Error>; serve():Effect.Effect<string,Error>; close():Effect.Effect<void>; request(secret:" +
        (d.secrets.map((n) => JSON.stringify(n)).join("|") || "never") +
        ", method:string,url:string,body:string):Effect.Effect<string,Error>";
      replace(
        d.run.start.start,
        "export effect function ci_" +
          d.name +
          "(ctx: {" +
          ctx +
          "})" +
          (d.produces
            ? ": Effect.Effect<" +
              d.produces +
              ', unknown, import("effect/Scope").Scope>'
            : "") +
          " ",
      );
      copy(d.run.end.end);
      replace(d.end.end, "");
    } else if (d.schema) {
      replace(d.schema.start.start, "export schema " + d.name + " ");
      copy(d.schema.end.end);
      replace(d.end.end, "");
    } else if (d.kind === "artifact")
      replace(
        d.end.end,
        d.alias
          ? "export type " + d.name + " = " + d.alias + ";"
          : "export schema " +
              d.name +
              " { " +
              d.type.replace(/\r?\n/g, " ") +
              " }",
      );
    else replace(d.end.end, d.kind === "pipeline" ? schedule(waves) : "");
  }
  copy(source.length);
  return {
    fileName,
    source,
    code,
    segments,
    diagnostics,
    waves,
    jobs,
    secrets,
    artifacts,
    pipeline,
  };
}
export function lower(input) {
  const { code, diagnostics, segments } = analyze(input);
  return { code, diagnostics, segments };
}
