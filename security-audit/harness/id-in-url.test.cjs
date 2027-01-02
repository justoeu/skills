"use strict";

// A regra do dono sobre IDs em URL só vale se chegar aos dois lados: quem revisa e quem confere o achado.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { promptPart, withParts } = require("../attack-classes.cjs");

const SKILL = path.join(__dirname, "..");
const RULE = promptPart("ID_IN_URL");
const count = (text) => text.split(RULE).length - 1;

function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "id-in-url-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" });
  const write = (body) => fs.writeFileSync(path.join(dir, "routes.js"), body);
  git("init", "-q", "-b", "main");
  write("app.get('/me', auth, me);\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  write("app.get('/me', auth, me);\napp.get('/users/:id', auth, own, show);\n");
  git("commit", "-qam", "rota");
  return { dir, out: path.join(dir, ".git", "out") };
}
const run = (command, args, cwd) => execFileSync(process.execPath, [path.join(__dirname, "run.cjs"), command, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("o pacote da unidade leva a regra uma vez", (t) => {
  const { dir, out } = repo(t);
  run("plan-units", ["--repo", dir, "--out", out], dir);
  const packets = fs.readdirSync(path.join(out, "packets"));
  assert.ok(packets.length);
  for (const p of packets) assert.equal(count(fs.readFileSync(path.join(out, "packets", p), "utf8")), 1, p);
});

test("o pacote do diff leva a regra uma vez", (t) => {
  const { dir, out } = repo(t);
  run("build-packet", ["--base", "HEAD~1", "--head", "HEAD", "--out", `${out}.md`], dir);
  assert.equal(count(fs.readFileSync(`${out}.md`, "utf8")), 1);
});

test("quem confere recebe a regra, e ela decide no lugar dos motivos de descarte", () => {
  for (const f of ["unit-review/verify.md", "diff-review/verify.md"]) {
    const text = withParts(fs.readFileSync(path.join(SKILL, f), "utf8"));
    assert.equal(count(text), 1, f);
    assert.match(text, /`id-in-url`, this rule decides in place of steps? (3 and 4|2) /, f);
  }
});

test("a regra nomeia o que não serve de desculpa", () => {
  for (const excuse of ["needs a login", "ownership check exists", "UUID", "administrators", "best practice"]) assert.ok(RULE.includes(excuse), excuse);
});

test("o achado de IDs em URL não se junta ao de falta de checagem de dono", () => {
  const { sameDefect } = require("../unit-review/merge-units.cjs");
  const ids = { file: "src/routes.js", line: 9, category: "id-in-url", title: "Internal identifiers exposed by src/routes.js: 6 URLs (user, order, invoice)" };
  for (const title of ["Order ID in URL has no ownership check", "Missing ownership check on GET /invoices/:id", "Any user can read any invoice"]) {
    for (const line of [9, 11]) assert.equal(sameDefect(ids, { file: ids.file, line, category: "idor", title }), false, title);
  }
});
