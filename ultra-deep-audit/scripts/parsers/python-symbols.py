"""Parse source supplied on stdin without importing the audited module."""
import ast
import json
import sys


def symbols(source):
    try:
        tree = ast.parse(source)
        return sorted(
            ({"symbol": getattr(n, "name", "lambda"), "line": n.lineno,
              "end_line": n.end_lineno}
             for n in ast.walk(tree)
             if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda))),
            key=lambda span: span["line"],
        )
    except (SyntaxError, ValueError, RecursionError, AttributeError):
        return None


json.dump([symbols(src) for src in json.load(sys.stdin)], sys.stdout)
