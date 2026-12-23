import fs from "node:fs";
import path from "node:path";

// Names only. A project can impose narrower rules, including on ordinary files.
export function protectedName(rel) {
  return rel
    .split("/")
    .some((name) =>
      /^(?:\.config|\.ssh|\.aws|\.gnupg|\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|.*\.(?:pem|key|p12|pfx))$/i.test(
        name,
      ),
    );
}

export function sourceScope(root, value) {
  if (value == null) return [];
  if (typeof value !== "string") throw Error("invalid source scope");
  return [
    ...new Set(
      value.split(",").map((item) => {
        const trimmed = item.trim();
        if (!trimmed) throw Error("empty source scope");
        const rel = path
          .relative(root, path.resolve(root, trimmed))
          .split(path.sep)
          .join("/");
        if (
          !rel ||
          rel === ".." ||
          rel.startsWith("../") ||
          path.isAbsolute(rel) ||
          protectedName(rel) ||
          rel.split("/").includes(".git")
        )
          throw Error("source scope outside permitted paths");
        return rel;
      }),
    ),
  ];
}

export function selected(rel, roots, directory = false) {
  return (
    !protectedName(rel) &&
    (!roots.length ||
      roots.some(
        (s) =>
          rel === s ||
          rel.startsWith(s + "/") ||
          (directory && s.startsWith(rel + "/")),
      ))
  );
}

// A tracked directory can be replaced with a symlink between two runs.
export function checkParents(root, rel) {
  let p = root;
  for (const part of rel.split("/").slice(0, -1)) {
    p = path.join(p, part);
    if (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("symlink in source scope");
  }
}
