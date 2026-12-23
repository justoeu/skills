import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fixture, put, run, ok, scripts } from "./pack-fixture.mjs";
import { inventory } from "../source-inventory.mjs";

function corpus(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "audit-sources-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("language parsers bound nested, multiline and adjacent symbols without executing source", (t) => {
  const root = corpus(t);
  put(
    root,
    "test.go",
    [
      "package example",
      "func Outer() {",
      ' _ = "{" // }',
      " inner := func() {",
      "   /* } */",
      " }",
      " inner()",
      "}",
      "func End() {}",
    ].join("\n"),
  );
  put(
    root,
    "sample.tsx",
    [
      "const render = (",
      " x: number",
      ") => {",
      ' const nested = () => /[{}]/.test("{");',
      " return <span>{x}</span>;",
      "};",
      'throw new Error("do not evaluate");',
    ].join("\n"),
  );
  put(
    root,
    "sample.py",
    [
      "async def outer(",
      "    value",
      "):",
      '    text = """',
      "fake def",
      '"""',
      "    def nested():",
      "        return value",
      "    return nested()",
      "# comment",
      "raise RuntimeError()",
    ].join("\n"),
  );
  const results = JSON.parse(
    ok("measure-quality.mjs", ["--root", root, "--strict"], root).stdout,
  );
  const spans = Object.fromEntries(
    results.symbol_boundaries.map((f) => [
      f.path,
      [f.parser, ...f.symbols.map((s) => [s.symbol, s.line, s.end_line])],
    ]),
  );
  assert.deepEqual(spans["test.go"], [
    "go/parser",
    ["Outer", 2, 8],
    ["anonymous", 4, 6],
    ["End", 9, 9],
  ]);
  assert.deepEqual(spans["sample.tsx"], [
    "typescript",
    ["render", 1, 6],
    ["nested", 4, 4],
  ]);
  assert.deepEqual(spans["sample.py"], [
    "python-ast",
    ["outer", 1, 9],
    ["nested", 7, 8],
  ]);
});

test("failed parser and malformed files retain explicit heuristic status", (t) => {
  const root = corpus(t);
  put(root, "broken.ts", "function broken() {");
  put(root, "valid.go", "package example\nfunc Example() {}");
  const result = spawnSync(
    process.execPath,
    [path.join(scripts, "measure-quality.mjs"), "--root", root],
    { cwd: root, env: { PATH: root }, encoding: "utf8" },
  );
  assert.equal(result.status, 0);
  const spans = JSON.parse(result.stdout).symbol_boundaries;
  assert.deepEqual(
    spans.map((s) => [s.parser, s.reason]),
    [
      ["heuristic", "parse-error"],
      ["heuristic", "parser-unavailable"],
    ],
  );
});

test("name preview and all stages share the run selection and do not open excluded content", (t) => {
  const { root } = fixture(t);
  put(
    root,
    "src/a/b/c/d/e/f/g/package.json",
    '{"name":"fixture","version":"1.0.0"}',
  );
  put(root, "src/info.txt", "ok");
  put(root, "src/.env", "not for reports");
  put(root, "src/.npmrc", "ignored");
  put(root, "src/.config/private.js", "ignored");
  put(root, "src/node_modules/a/package.json", "ignored");
  put(root, ".gitignore", "src/ignored.js\n");
  put(root, "src/ignored.js", "ignored");
  put(root, ".github/workflows/ci.yml", "name: CI");
  put(root, "elsewhere/package.json", "{");
  fs.symlinkSync(
    "../elsewhere/package.json",
    path.join(root, "src/package.json"),
  );
  const args = ["--root", root, "--scope", "src,.github"];
  const preview = JSON.parse(ok("source-inventory.mjs", args, root).stdout);
  assert.deepEqual(preview.files, [
    ".github/workflows/ci.yml",
    "src/a/b/c/d/e/f/g/package.json",
    "src/code.mjs",
    "src/info.txt",
  ]);
  assert.ok(!inventory(root).files.includes(".github/workflows/ci.yml"));
  const dir = ok(
    "pack-state.mjs",
    ["init", ...args, "--agents", "agent-atlas.json"],
    root,
  ).stdout.trim();
  const stages = ["detect-stack", "measure-quality", "check-deps-latest"];
  const records = stages.map(
    (s) => JSON.parse(ok(s + ".mjs", ["--dir", dir], root).stdout).inventory,
  );
  for (const report of records) {
    assert.equal(report.selection, preview.selection);
    assert.deepEqual(
      report.files.map((f) => f.path),
      preview.files,
    );
    assert.equal(report.counts.eligible, 4);
    assert.equal(report.complete, true);
  }
  assert.deepEqual(
    records.map((r) => r.counts.processed),
    [2, 1, 1],
  );
  assert.equal(
    run("measure-quality.mjs", ["--dir", dir, "--scope", "elsewhere"], root)
      .status,
    1,
  );
  put(root, "src/added.ts", "// new file");
  for (const stage of stages)
    assert.notEqual(run(stage + ".mjs", ["--dir", dir], root).status, 0);
  ok("pack-state.mjs", ["snapshot", "--dir", dir], root);
  assert.equal(
    JSON.parse(ok("measure-quality.mjs", ["--dir", dir], root).stdout).inventory
      .counts.eligible,
    5,
  );
});

test("a directory read failure stays visible and prevents complete coverage", (t) => {
  const root = corpus(t);
  put(root, "denied/example.go", "package sample");
  const original = fs.readdirSync;
  t.mock.method(fs, "readdirSync", function (dir, ...args) {
    if (path.basename(dir) === "denied")
      throw Object.assign(new Error("restricted"), { code: "EACCES" });
    return original(dir, ...args);
  });
  const scan = inventory(root);
  assert.equal(scan.report("stack").complete, false);
  assert.deepEqual(scan.traversal.unreadable_dirs, [
    { path: "denied", error: "EACCES" },
  ]);
});

test("a file replaced by a symlink after inventory cannot be read", (t) => {
  const root = corpus(t);
  const selected = put(root, "src/policy.json", "{}");
  put(root, "other/file.json", "{}");
  const files = inventory(root, { scope: "src" });
  fs.unlinkSync(selected);
  fs.symlinkSync("../other/file.json", selected);
  assert.throws(() => files.read(selected), /cannot read/);
  assert.equal(files.report("quality").complete, false);
  assert.throws(() => files.read("other/file.json"), /outside inventory/);
});

test("selection drift blocks init before opening a newly added file", (t) => {
  const root = corpus(t);
  put(root, "src/code.js", "export const n=1");
  const preview = inventory(root);
  put(root, "src/added.js", "unreviewed");
  const args = [
    "init",
    "--mode",
    "full",
    "--root",
    root,
    "--agents",
    "agent-atlas.json",
    "--selection",
    preview.selection,
  ];
  const result = run("pack-state.mjs", args, root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /inventory changed/);
  assert.ok(!fs.existsSync(path.join(root, "Docs")));
});

test("a different or incomplete stage inventory cannot attest full coverage", (t) => {
  const { root, dir } = fixture(t);
  const record = JSON.parse(
    ok("detect-stack.mjs", ["--dir", dir], root).stdout,
  );
  for (const [file, doc] of [
    ["agent-sentinel.json", []],
    ["stack.json", record],
  ]) {
    put(dir, file, doc);
    ok("pack-state.mjs", ["bind", "--dir", dir, "--file", file], root);
  }
  ok("merge-findings.mjs", ["--dir", dir], root);
  const status = () =>
    JSON.parse(ok("pack-state.mjs", ["status", "--dir", dir], root).stdout);
  assert.equal(status().audit_complete, true);
  record.inventory.files.pop();
  put(dir, "stack.json", record);
  ok("pack-state.mjs", ["bind", "--dir", dir, "--file", "stack.json"], root);
  assert.equal(status().audit_complete, false);
});
