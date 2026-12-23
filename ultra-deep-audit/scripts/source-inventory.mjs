import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkParents,
  protectedName,
  selected,
  sourceScope,
} from "./source-scope.mjs";

const generated = new Set([
  ".git",
  "node_modules",
  "vendor",
  ".build",
  "dist",
  "target",
  "coverage",
  "__pycache__",
  ".gradle",
  ".idea",
  "Pods",
  "DerivedData",
  "graphify-out",
  ".venv",
  "venv",
]);
const defaultExclude = ["Docs/audit/ultra-deep", "docs/audits/ultra-deep"];

function gitIgnored(root, names) {
  if (!names.length) return new Set();
  const options = {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  };
  const git = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], options);
  if (git.status !== 0) {
    if (fs.existsSync(path.join(root, ".git")))
      throw Error("cannot inspect Git worktree");
    return new Set();
  }
  const input = names.join("\0") + "\0";
  const r = spawnSync("git", ["check-ignore", "--stdin", "-z"], {
    ...options,
    input,
    maxBuffer: Math.max(Buffer.byteLength(input) + 1, 1024 * 1024),
  });
  if (![0, 1].includes(r.status) || r.error)
    throw Error("cannot check Git exclusions");
  return new Set(r.stdout.split("\0").filter(Boolean));
}

// Finish name selection before any consumer opens source bytes.
export function inventory(
  root,
  { scope = null, exclude = [], maxDepth = 64 } = {},
) {
  root = path.resolve(root);
  const roots = sourceScope(root, scope).sort();
  const excluded = [...defaultExclude, ...exclude];
  const traversal = {
    max_depth: maxDepth,
    deepest_dir_depth: 0,
    truncated_dirs: [],
    skipped_dirs: [],
    skipped_files: [],
    unreadable_dirs: [],
    unreadable_files: [],
    invalid_scopes: [],
  };
  const candidates = [];
  function walk(rel, depth) {
    traversal.deepest_dir_depth = Math.max(depth, traversal.deepest_dir_depth);
    if (depth > maxDepth) return void traversal.truncated_dirs.push(rel);
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (e) {
      traversal.unreadable_dirs.push({
        path: rel || ".",
        error: e.code || "unreadable",
      });
      return;
    }
    for (const ent of entries) {
      const file = rel ? rel + "/" + ent.name : ent.name;
      const dir = ent.isDirectory();
      let reason;
      if (protectedName(ent.name)) reason = "protected";
      else if (
        rel === ".ultra-deep-audit" &&
        ent.name !== "dependency-policy.json"
      )
        reason = "hidden";
      else if (generated.has(ent.name) || excluded.includes(file))
        reason = "excluded";
      else if (!selected(file, roots, dir)) reason = "scope";
      else if (ent.isSymbolicLink()) reason = "symlink";
      else if (
        dir &&
        ent.name.startsWith(".") &&
        file !== ".ultra-deep-audit" &&
        !roots.some((s) => s === file || s.startsWith(file + "/"))
      )
        reason = "hidden";
      else if (dir) {
        walk(file, depth + 1);
        continue;
      } else if (ent.isFile()) {
        candidates.push(file);
        continue;
      } else reason = "special";
      (dir ? traversal.skipped_dirs : traversal.skipped_files).push({
        path: file,
        reason,
      });
    }
  }
  walk("", 0);
  const ignored = gitIgnored(root, candidates);
  const files = candidates.filter((f) => !ignored.has(f)).sort();
  for (const file of ignored)
    traversal.skipped_files.push({ path: file, reason: "git-ignored" });
  traversal.invalid_scopes = roots.filter(
    (s) => !files.some((f) => s === f || f.startsWith(s + "/")),
  );
  const eligible = new Set(files);
  const relative = (file) =>
    path.relative(root, path.resolve(root, file)).split(path.sep).join("/");
  const has = (file) => eligible.has(relative(file));
  const selection = createHash("sha256")
    .update(JSON.stringify([roots, files]))
    .digest("hex");
  const processed = new Set();
  function read(file, encoding) {
    const rel = relative(file);
    if (!eligible.has(rel)) throw Error("source outside inventory");
    const p = path.join(root, rel);
    try {
      checkParents(root, rel);
      if (!fs.lstatSync(p).isFile()) throw Error("source changed type");
      const data = fs.readFileSync(p, encoding);
      processed.add(rel);
      return data;
    } catch (e) {
      traversal.unreadable_files.push({
        path: rel,
        reason: e.code || "unreadable",
      });
      throw Error("cannot read selected source");
    }
  }
  function report(stage) {
    const failed = new Set(traversal.unreadable_files.map((x) => x.path));
    const paths = files.map((file) => ({
      path: file,
      status: failed.has(file)
        ? "unreadable"
        : processed.has(file)
          ? "processed"
          : "unsupported",
    }));
    const counts = {
      eligible: files.length,
      processed: 0,
      unreadable: 0,
      unsupported: 0,
      skipped: traversal.skipped_dirs.length + traversal.skipped_files.length,
    };
    for (const item of paths) counts[item.status]++;
    const complete =
      !traversal.invalid_scopes.length &&
      !traversal.truncated_dirs.length &&
      !traversal.unreadable_dirs.length &&
      !traversal.unreadable_files.length;
    return { stage, selection, scope: roots, counts, complete, files: paths };
  }
  return {
    root,
    files,
    has,
    read,
    processed,
    traversal,
    report,
    selection,
    roots,
  };
}

export function cliInventory(args = process.argv.slice(2)) {
  function option(name) {
    const i = args.indexOf("--" + name);
    if (i < 0) return null;
    if (
      !args[i + 1] ||
      args[i + 1].startsWith("--") ||
      i !== args.lastIndexOf("--" + name)
    )
      throw Error("invalid --" + name);
    return args[i + 1];
  }
  const dir = option("dir"),
    scope = option("scope"),
    root = option("root");
  const maxDepth = Number(option("max-depth") ?? 64);
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1)
    throw Error("invalid depth");
  if (!dir) return inventory(root || ".", { scope, maxDepth });
  if (root || scope)
    throw Error("use --dir alone to inherit the pack selection");
  const meta = JSON.parse(
    fs.readFileSync(path.join(dir, "run-meta.json"), "utf8"),
  );
  if (meta.schema_version !== 2 || !meta.source_selection)
    throw Error("initialize a fresh pack");
  const result = inventory(meta.root, {
    scope: meta.scope,
    exclude: meta.excludes,
    maxDepth,
  });
  if (
    result.selection !== meta.source_selection ||
    !result.report("scan").complete
  )
    throw Error(
      "source inventory changed, review selection before refreshing the snapshot",
    );
  return result;
}

export function isEntrypoint(url) {
  return Boolean(
    process.argv[1] &&
    fs.existsSync(process.argv[1]) &&
    fs.realpathSync(process.argv[1]) === fileURLToPath(url),
  );
}

if (isEntrypoint(import.meta.url)) {
  const inv = cliInventory();
  console.log(
    JSON.stringify(
      { selection: inv.selection, files: inv.files, traversal: inv.traversal },
      null,
      2,
    ),
  );
  if (!inv.report("preview").complete) process.exitCode = 1;
}
