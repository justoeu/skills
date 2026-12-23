import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let ts;

function typescriptSymbols(file, source) {
  // Resolve only the pinned compiler in this skill, never project plugins or tsconfig.
  ts ??= require("../../node_modules/typescript/lib/typescript.js");
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  if (tree.parseDiagnostics.length) return null;
  const spans = [];
  const line = (pos) => tree.getLineAndCharacterOfPosition(pos).line + 1;
  function visit(node) {
    if (ts.isFunctionLike(node) && node.body) {
      const id =
        node.name ||
        (ts.isVariableDeclaration(node.parent) ||
        ts.isPropertyAssignment(node.parent)
          ? node.parent.name
          : null);
      const symbol =
        id && ts.isIdentifier(id)
          ? id.text
          : ts.isConstructorDeclaration(node)
            ? "constructor"
            : "anonymous";
      spans.push({
        symbol,
        line: line(node.getStart(tree)),
        end_line: line(node.end - 1),
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return spans;
}

function batch(language, inputs) {
  const go = language === "go/parser";
  const env = {
    PATH: process.env.PATH,
    LANG: "C",
    GO111MODULE: "off",
    GOENV: "off",
    GOWORK: "off",
    GOTOOLCHAIN: "local",
    GOTELEMETRY: "off",
    GOPROXY: "off",
    CGO_ENABLED: "0",
    GOCACHE: path.join(os.homedir(), ".cache", "ultra-deep-audit", "go-build"),
  };
  const result = spawnSync(
    go ? "go" : "python3",
    go ? ["run", "go-symbols.go"] : ["-I", "-S", "python-symbols.py"],
    {
      cwd: here,
      env,
      timeout: 90000,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      input: JSON.stringify(inputs),
    },
  );
  if (result.status !== 0 || result.error) return null;
  try {
    const parsed = JSON.parse(result.stdout);
    return Array.isArray(parsed) && parsed.length === inputs.length
      ? parsed
      : null;
  } catch {
    return null;
  }
}

// Keep at most one bounded batch of source text. Do not retain raw diagnostics.
export function symbolReader(consume) {
  const queued = new Map();
  let size = 0;
  function finish() {
    for (const [language, entries] of queued) {
      const parsed = batch(
        language,
        entries.map((e) => e.source),
      );
      for (const [i, item] of entries.entries()) {
        consume(
          item.file,
          item.source,
          language,
          parsed?.[i],
          parsed ? "parse-error" : "parser-unavailable",
        );
      }
    }
    queued.clear();
    size = 0;
  }
  function add(file, source) {
    const ext = path.extname(file);
    const language =
      ext === ".go" ? "go/parser" : ext === ".py" ? "python-ast" : null;
    if (language) {
      if (size + source.length > 8_000_000) finish();
      if (!queued.has(language)) queued.set(language, []);
      queued.get(language).push({ file, source });
      size += source.length;
    } else if (/^\.(?:[mc]?[tj]s|[tj]sx)$/.test(ext)) {
      let spans,
        reason = "parse-error";
      try {
        spans = typescriptSymbols(file, source);
      } catch {
        reason = ts ? "parse-error" : "parser-unavailable";
      }
      consume(file, source, "typescript", spans, reason);
    } else consume(file, source, null, null, "unsupported-language");
  }
  return { add, finish };
}
