#!/usr/bin/env node
"use strict";

/**
 * Executa os scripts do upstream que copiam texto do repositório para um pacote de revisão, sem os
 * arquivos com nome típico de segredo. Só os nomes são examinados; o conteúdo nunca é aberto aqui.
 *
 *   node harness/run.cjs advise       [opções de advise.cjs]
 *   node harness/run.cjs plan-units   [opções de unit-review/plan-units.cjs]
 *   node harness/run.cjs build-packet [opções de diff-review/build-packet.cjs]
 *   node harness/run.cjs cross-unit   [opções de unit-review/cross-unit.cjs]
 *
 * advise e plan-units recebem um --exclude por arquivo de segredo; os nomes saem em stderr, para constar no
 * relatório como não lidos. build-packet não aceita exclusão: se a mudança toca um desses arquivos, nada é
 * gravado e o status é 12, para o usuário decidir; com o sim dele, repita com --user-allowed-secrets.
 * cross-unit lê documentos do projeto e, com --history, diffs antigos: harness/guard.cjs tira esses arquivos dos dois.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const EXIT_SECRETS = 12;
const ALLOW = "--user-allowed-secrets";
const SCRIPTS = {
  advise: "../advise.cjs",
  "plan-units": "../unit-review/plan-units.cjs",
  "build-packet": "../diff-review/build-packet.cjs",
  "cross-unit": "../unit-review/cross-unit.cjs",
};

const isSecretFile = (f) => {
  const name = f.split("/").pop().toLowerCase().replace(/([._-](bak|backup|old|orig|copy))+$/, "");
  if (/\.(example|sample|template|dist|pub)$|\.schema\.\w+$/.test(name) || /\.([cm]?[jt]sx?|py|go|rb|java|kt|swift|rs|php|cs|md)$/.test(name)) return false;
  const data = /\.(json|ya?ml|toml|ini|txt|properties|csv|conf|xml)$/.test(name);
  return /^\.env($|[._-])|\.env$/.test(name) ||
    /^(\.envrc|\.npmrc|\.yarnrc\.yml|\.netrc|\.pypirc|\.pgpass|\.htpasswd|\.git-credentials|credentials|id_(rsa|dsa|ecdsa|ed25519))$/.test(name) ||
    /\.(pem|key|p8|p12|pfx|ppk|jks|keystore|kdbx|token|tfvars|tfstate)(\.(json|\d+))*$/.test(name) ||
    /(^|\/)\.docker\/config\.json$/i.test(f) ||
    (data && (/(credentials?|secrets?|passwords|(access|root)[-_]?keys?)(\.[\w-]+|[_-](prod|production|staging|stage|dev|development|test|local|qa|hml|v\d+))*\.\w+$/.test(name) ||
      /service[-_]?account/.test(name) || /(^|\/)\.?secrets?\//i.test(f)));
};

/** O próprio nome ou, se for link simbólico, o do arquivo para onde ele aponta. */
function pointsToSecret(repo, f) {
  if (isSecretFile(f)) return true;
  try {
    const full = path.join(repo, f);
    return fs.lstatSync(full).isSymbolicLink() && isSecretFile(fs.realpathSync(full));
  } catch (_) { return false; }
}

/** Argumentos finais do script, ou { refused } com os arquivos de segredo que a mudança leva ao pacote. */
function prepare(command, args) {
  if (args.includes("--help") || args.includes("-h") || command === "cross-unit") return { args, withheld: [] };
  const opts = require(SCRIPTS[command]).parseArgs(args);
  if (command === "build-packet") {
    if (opts.writeHostInstructions) return { args, withheld: [] };
    const secret = require(SCRIPTS[command]).build(opts).meta.files.filter((f) => [f.path, f.old_path].filter(Boolean).some(isSecretFile));
    // Só o papel "review" leva o diff ao pacote; dos outros, vai o nome.
    const names = (inPacket) => secret.filter((f) => (f.role === "review") === inPacket).map((f) => f.path);
    return { args, withheld: names(false), refused: names(true) };
  }
  const repo = path.resolve(opts.repo);
  const planner = require(SCRIPTS["plan-units"]);
  const named = new Set(opts.scope.map((s) => s.replace(/^\.\//, "")));
  // O planner já ignora os nomes que não revisa (.pem, por exemplo), a não ser que o escopo os cite.
  const withheld = planner.listFiles(repo).files.filter((f) => pointsToSecret(repo, f) && (named.has(f) || planner.roleOfPath(f).review));
  const extra = [];
  // Com --exclude na linha de comando, o planner deixa de herdar o escopo do baseline: repita-o aqui.
  if (withheld.length && opts.baseline && !opts.scope.length && !opts.exclude.length) {
    const scope = JSON.parse(fs.readFileSync(opts.baseline, "utf8")).scope || [];
    for (const s of scope) extra.push(...(s.startsWith("!") ? ["--exclude", s.slice(1)] : ["--scope", s]));
  }
  const already = new Set([...opts.exclude, ...extra]);
  for (const f of withheld) if (!already.has(f)) extra.push("--exclude", f);
  return { args: [...args, ...extra], withheld };
}

function main(argv) {
  const [command, ...rest] = argv;
  const allowed = rest.includes(ALLOW);
  const given = rest.filter((a) => a !== ALLOW);
  if (!Object.hasOwn(SCRIPTS, command || "")) {
    process.stderr.write(`usage: run.cjs ${Object.keys(SCRIPTS).join("|")} [opções do script]\n`);
    return 2;
  }
  let ready;
  try { ready = prepare(command, given); } catch (error) {
    process.stderr.write(`run.cjs: ${error.message}\n`);
    return 2;
  }
  const names = (list) => list.map((f) => `  ${JSON.stringify(f)}\n`).join("");
  if (ready.refused && ready.refused.length && !allowed) {
    process.stderr.write(`run.cjs: a mudança toca arquivos com nome de segredo, e o pacote levaria o conteúdo deles ao modelo. Nada foi gravado; pergunte ao usuário:\n${names(ready.refused)}`);
    return EXIT_SECRETS;
  }
  if (ready.withheld.length) process.stderr.write(`run.cjs: ${ready.withheld.length} arquivo(s) com nome de segredo fora da revisão; registre-os como não lidos:\n${names(ready.withheld)}`);
  // Só em cross-unit: o guard carrega o planner, e um módulo já carregado não roda como script principal.
  const guard = command === "cross-unit" ? ["--require", path.join(__dirname, "guard.cjs")] : [];
  const r = spawnSync(process.execPath, [...guard, path.join(__dirname, SCRIPTS[command]), ...ready.args], { stdio: "inherit" });
  if (r.error) process.stderr.write(`run.cjs: ${command} não executou: ${r.error.message}\n`);
  return r.status === null ? 2 : r.status;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { EXIT_SECRETS, isSecretFile, pointsToSecret, prepare };
