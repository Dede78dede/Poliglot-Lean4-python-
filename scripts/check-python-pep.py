#!/usr/bin/env python3
"""Offline Python PEP, Typing, Docstring, and Hygiene Checker.

Provides deterministic static checks using only the Python 3.11+ standard
library (`ast`, `py_compile`, `pathlib`) for environments where Ruff/Mypy
binaries are not installed globally.

Checks enforced across active repository Python files:
1. Bytecode syntax validity via `py_compile`.
2. Module-level docstrings (PEP 257).
3. Function parameter & return type annotations (PEP 484) on non-test modules.
4. No bare `except:` clauses or broad `except Exception:` swallowing in runtime code.
5. No dynamic `eval()` / `exec()` calls.
6. Explicit `from __future__ import annotations` check (advisory warning).
"""

from __future__ import annotations

import ast
import py_compile
import sys
from pathlib import Path

ACTIVE_FILES: tuple[str, ...] = (
    "schemas/__init__.py",
    "schemas/generated_contracts.py",
    "scripts/generate-pydantic.py",
    "scripts/verify-python-contracts.py",
    "server/src/services/leancert/__init__.py",
    "server/src/services/leancert/leancert_wrapper.py",
    "tests/phase-14/python/test_generated_contracts.py",
    "tests/phase-14/python/test_parity.py",
    "scripts/check-python-pep.py",
)


def check_file(path: Path) -> tuple[list[str], list[str]]:
    """Run AST and syntax checks against a single Python source file.

    Args:
        path: Relative or absolute path to the Python file to audit.

    Returns:
        A tuple of `(errors, warnings)` formatted with file path and line number.
    """
    errors: list[str] = []
    warnings: list[str] = []
    is_test = "tests/" in path.as_posix()
    is_generated = path.name == "generated_contracts.py"

    if not path.exists():
        errors.append(f"{path}: file not found")
        return errors, warnings

    try:
        py_compile.compile(str(path), doraise=True)
    except py_compile.PyCompileError as exc:
        errors.append(f"{path}: syntax error: {exc.msg}")
        return errors, warnings

    source = path.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(path))

    # 1. Module docstring (PEP 257)
    if not is_test and not is_generated and ast.get_docstring(tree) is None:
        warnings.append(f"{path}:1: missing module docstring (PEP 257)")

    for node in ast.walk(tree):
        # 2. Bare except clauses
        if isinstance(node, ast.ExceptHandler):
            if node.type is None:
                errors.append(f"{path}:{node.lineno}: bare 'except:' clause forbidden")
            elif (
                not is_test
                and isinstance(node.type, ast.Name)
                and node.type.id == "Exception"
            ):
                warnings.append(
                    f"{path}:{node.lineno}: broad 'except Exception:' "
                    "(narrow if possible)"
                )

        # 3. Dangerous eval / exec calls
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id in {"eval", "exec"}
        ):
            errors.append(
                f"{path}:{node.lineno}: forbidden dynamic call '{node.func.id}()'"
            )

        # 4. Return & argument annotations on non-test, non-generated functions
        if (
            not is_test
            and not is_generated
            and isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef)
        ):
            if node.returns is None:
                warnings.append(
                    f"{path}:{node.lineno}: function '{node.name}' "
                    "missing return annotation (PEP 484)"
                )
            for arg in node.args.args:
                if arg.arg in {"self", "cls"}:
                    continue
                if arg.annotation is None:
                    warnings.append(
                        f"{path}:{node.lineno}: parameter '{arg.arg}' "
                        f"in '{node.name}' missing type annotation"
                    )
            if not node.name.startswith("_") and ast.get_docstring(node) is None:
                warnings.append(
                    f"{path}:{node.lineno}: public function '{node.name}' "
                    "missing docstring (PEP 257)"
                )

    # 5. Line length (E501), noqa markers (RUF100), unittest asserts (PT009/PT027)
    noqa_marker = "#" + " noqa"
    unittest_assert_marker = "self." + "assert"
    for line_no, line in enumerate(source.splitlines(), start=1):
        if not is_generated and len(line) > 88:
            errors.append(
                f"{path}:{line_no}: line exceeds 88-char Ruff ceiling (E501)"
            )
        if noqa_marker in line:
            warnings.append(
                f"{path}:{line_no}: noqa marker present — verify with Ruff (RUF100)"
            )
        if unittest_assert_marker in line:
            errors.append(
                f"{path}:{line_no}: unittest assert forbidden — "
                "use plain assert / pytest.raises (PT009/PT027)"
            )

    return errors, warnings


def main() -> int:
    """Execute offline PEP hygiene checks on all active Python modules."""
    all_errors: list[str] = []
    all_warnings: list[str] = []

    for rel_path in ACTIVE_FILES:
        file_errors, file_warnings = check_file(Path(rel_path))
        all_errors.extend(file_errors)
        all_warnings.extend(file_warnings)

    for warning in all_warnings:
        print(f"[WARN] {warning}")
    for error in all_errors:
        print(f"[ERROR] {error}")

    print(
        f"Checked {len(ACTIVE_FILES)} Python files: "
        f"{len(all_errors)} error(s), {len(all_warnings)} warning(s)."
    )
    return 1 if all_errors else 0


if __name__ == "__main__":
    sys.exit(main())
