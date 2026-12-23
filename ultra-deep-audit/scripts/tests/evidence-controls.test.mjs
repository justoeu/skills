import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { auditState, read, snapshot } from "../pack-contract.mjs";
import {
  boundPut,
  finding,
  fixture,
  ok,
  put,
  run,
  scripts,
} from "./pack-fixture.mjs";

function merge(dir, changes = {}) {
  boundPut(dir, "agent-sentinel.json", [finding(changes)]);
  ok("merge-findings.mjs", ["--dir", dir], dir);
  return read(path.join(dir, "FINDINGS.json"));
}

test("record keeps only structured results, even with multiline output", (t) => {
  const { dir, root } = fixture(t);
  const [{ id }] = merge(dir);
  const marker = "synthetic-canary-9274";
  const child = `console.log("first\\n" + process.argv[1]);
    console.error(process.argv[1]);
    process.exit(process.env.TEST_CANARY || process.env.ULTRA_PACK_LOCK_TOKEN ? 5 : 0)`;
  const r = spawnSync(
    process.execPath,
    [
      path.join(scripts, "pack-state.mjs"),
      "record",
      "--dir",
      dir,
      "--id",
      id,
      "--validation",
      "check",
      "--phase",
      "check",
      "--",
      process.execPath,
      "-e",
      child,
      marker,
    ],
    {
      cwd: root,
      env: { ...process.env, TEST_CANARY: marker },
      encoding: "utf8",
    },
  );
  assert.equal(r.status, 0);
  assert.equal((r.stdout + r.stderr).includes(marker), false);
  assert.equal(JSON.parse(r.stdout).exit_code, 0);
  ok("sync-progress.mjs", ["--dir", dir, "--refresh"], root);
  for (const rel of fs.readdirSync(dir, { recursive: true })) {
    const file = path.join(dir, rel);
    if (fs.statSync(file).isFile())
      assert.equal(fs.readFileSync(file, "utf8").includes(marker), false, rel);
  }
});

test("snapshot, resume and metrics respect selected paths before reading bytes", (t) => {
  const { root } = fixture(t);
  put(root, "private/a.js", "outside");
  put(root, "src/.config/hidden.js", "hidden");
  put(root, "src/.env.local", "synthetic");
  fs.symlinkSync("../private/a.js", path.join(root, "src/link.js"));
  const opened = [];
  const readFile = fs.readFileSync;
  t.mock.method(fs, "readFileSync", function (file, ...args) {
    opened.push(path.relative(fs.realpathSync(root), file));
    return readFile(file, ...args);
  });
  snapshot(root, [], "src");
  assert.deepEqual(opened, ["src/code.mjs"]);
  t.mock.restoreAll();
  for (const scope of ["../", "src/.config", "src/link.js", "absent"]) {
    const res = run(
      "pack-state.mjs",
      [
        "init",
        "--root",
        root,
        "--scope",
        scope,
        "--agents",
        "agent-sentinel.json",
      ],
      root,
    );
    assert.notEqual(res.status, 0);
  }
  const dir = ok(
    "pack-state.mjs",
    [
      "init",
      "--root",
      root,
      "--scope",
      "src",
      "--agents",
      "agent-sentinel.json",
    ],
    root,
  ).stdout.trim();
  const before = read(path.join(dir, "run-meta.json")).snapshot;
  put(root, "private/a.js", "changed");
  const refresh = () =>
    ok("pack-state.mjs", ["snapshot", "--dir", dir], root).stdout.trim();
  assert.equal(refresh(), before);
  put(root, "src/code.mjs", "changed");
  assert.notEqual(refresh(), before);
  const metrics = JSON.parse(
    ok("measure-quality.mjs", ["--root", root, "--scope", "src"], root).stdout,
  );
  assert.equal(metrics.files_scanned, 1);
  for (const scope of ["../", "src/.config", "src/link.js"])
    assert.notEqual(
      run(
        "measure-quality.mjs",
        ["--root", root, "--scope", scope, "--strict"],
        root,
      ).status,
      0,
    );
});

test("open review binds the complete finding to the declared producer and a different reviewer", (t) => {
  const { root } = fixture(t);
  const dir = ok(
    "pack-state.mjs",
    [
      "init",
      "--root",
      root,
      "--require-review",
      "--agents",
      "agent-sentinel.json",
    ],
    root,
  ).stdout.trim();
  const rows = merge(dir);
  const id = rows[0].id;
  const review = (name, decision) =>
    run(
      "pack-state.mjs",
      [
        "review-open",
        "--dir",
        dir,
        "--id",
        id,
        "--reviewer",
        name,
        "--decision",
        decision,
      ],
      root,
    );
  assert.equal(auditState(dir, rows).pack_complete, true);
  assert.equal(auditState(dir, rows).audit_complete, false);
  assert.notEqual(review("sentinel", "confirmed").status, 0);
  assert.equal(review("qa-2", "pending").status, 0);
  assert.equal(auditState(dir, rows).audit_complete, false);
  assert.equal(review("qa-2", "confirmed").status, 0);
  assert.equal(auditState(dir, rows).audit_complete, true);
  const next = merge(dir, { severity: "MEDIUM" });
  assert.equal(next[0].id, id);
  assert.deepEqual(auditState(dir, next).open_review.pending, [id]);
  assert.equal(review("qa-3", "confirmed").status, 0);
  assert.equal(auditState(dir, next).audit_complete, true);
  const commit = spawnSync(
    "git",
    ["commit", "--allow-empty", "-m", "new revision"],
    { cwd: root },
  );
  assert.equal(commit.status, 0);
  assert.equal(auditState(dir, next).audit_complete, false);
});

test("stack inventories deep manifests, excludes symlinks, reports invalid input", (t) => {
  const { root } = fixture(t);
  put(root, "src/a/b/c/d/e/f/g/go.mod", "module fixture");
  put(root, "src/package.json", "{");
  put(root, "other/pom.xml", "<project/>");
  fs.symlinkSync("../other/pom.xml", path.join(root, "src/pom.xml"));
  const stack = JSON.parse(
    ok("detect-stack.mjs", ["--root", root, "--scope", "src"], root).stdout,
  );
  assert.ok(stack.languages.includes("go"));
  assert.equal(stack.ecosystems.includes("maven"), false);
  assert.equal(stack.traversal.complete, false);
  assert.deepEqual(stack.traversal.unreadable, ["src/package.json"]);
});

test("Go test paths are distinct from production and clones omit source", (t) => {
  const { root } = fixture(t);
  const code =
    "func Example() {\n" +
    Array.from(
      { length: 15 },
      (_, n) => "  if x > " + n + ' { println("synthetic-marker") }',
    ).join("\n") +
    "\n}";
  for (const file of ["src/testimony.go", "src/latest/unit_test.go"])
    put(root, file, code);
  const metrics = JSON.parse(
    ok("measure-quality.mjs", ["--root", root, "--scope", "src"], root).stdout,
  );
  assert.deepEqual(
    metrics.test_hotspots.map((f) => f.path),
    ["src/latest/unit_test.go"],
  );
  assert.deepEqual(
    metrics.production_hotspots.map((f) => f.path),
    ["src/testimony.go"],
  );
  assert.ok(metrics.clones.length);
  assert.equal(JSON.stringify(metrics).includes("synthetic-marker"), false);
});

test("report lists only registered roles and expands precisely the collapsed blocks", (t) => {
  const { dir, root } = fixture(t);
  merge(dir);
  const output = path.join(dir, "report.html");
  ok(
    "build-report.mjs",
    ["--findings", path.join(dir, "FINDINGS.json"), "--out", output],
    root,
  );
  const html = fs.readFileSync(output, "utf8");
  const elements = new Map();
  const detail = { style: {} };
  const document = {
    getElementById(id) {
      if (!elements.has(id))
        elements.set(id, {
          addEventListener(event, fn) {
            this[event] = fn;
          },
          querySelectorAll() {
            return [];
          },
        });
      return elements.get(id);
    },
    querySelectorAll(selector) {
      return selector.includes(".grid2") ? [detail] : [];
    },
    addEventListener() {},
  };
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document,
    window: { addEventListener() {} },
  });
  const chips = elements.get("agentList").innerHTML;
  assert.match(chips, /data-agent="Sentinel"/);
  assert.equal(chips.match(/data-agent=/g).length, 1);
  for (let i = 0; i < 2; i++) {
    elements.get("collapseAll").click();
    assert.equal(detail.style.display, "none");
  }
  elements.get("expandAll").click();
  assert.equal(detail.style.display, "");
});
