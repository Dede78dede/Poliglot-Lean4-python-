#!/usr/bin/env python3
"""Autonomous Python Contract Parity, PEP & Boundary Verification Runner.

Standard library unittest runner executing deterministic validation across:
1. AST parsing across all active and archived Python modules
2. PEP 8 (<= 88 chars, no trailing spaces/tabs) & PEP 257 docstrings
3. PEP 484 / mypy-strict parameter & return type annotation AST audit
4. PEP 561 py.typed markers & zero type-ignore suppressions
5. LeanCert Python SDK wrapper boundary, digest determinism, and CLI checks
6. ResultEnvelope, SerializedBridgeError, and Pydantic v2 strict boundary checks

Executable standalone with zero external testing dependencies (no pytest required).
Conforms to PEP 8, PEP 257, PEP 484, PEP 585, PEP 604, and PEP 621.
"""

from __future__ import annotations

import ast
import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from typing import Any

# Ensure workspace root is in sys.path
WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
if str(WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKSPACE_ROOT))

ACTIVE_PYTHON_FILES: tuple[Path, ...] = (
    WORKSPACE_ROOT / "schemas" / "generated_contracts.py",
    WORKSPACE_ROOT / "schemas" / "__init__.py",
    WORKSPACE_ROOT / "scripts" / "check-python-pep.py",
    WORKSPACE_ROOT / "scripts" / "generate-pydantic.py",
    WORKSPACE_ROOT / "scripts" / "verify-python-contracts.py",
    WORKSPACE_ROOT
    / "server"
    / "src"
    / "services"
    / "leancert"
    / "__init__.py",
    WORKSPACE_ROOT
    / "server"
    / "src"
    / "services"
    / "leancert"
    / "leancert_wrapper.py",
    WORKSPACE_ROOT / "tests" / "phase-14" / "python" / "test_parity.py",
    WORKSPACE_ROOT
    / "tests"
    / "phase-14"
    / "python"
    / "test_generated_contracts.py",
)

try:
    from pydantic import TypeAdapter, ValidationError  # noqa: E402

    from schemas.generated_contracts import (  # noqa: E402
        ConfigChange,
        ConfigProposal,
        LeanExecuteRequest,
        ProblemDetails,
        ProofOutcome,
        ProofReuseQuery,
        ResultEnvelope,
        ResultEnvelopeFailure,
        ResultEnvelopeSuccess,
        SerializedBridgeError,
    )

    PYDANTIC_AVAILABLE = True
    IMPORT_ERROR_MSG = ""
except ImportError as exc:
    PYDANTIC_AVAILABLE = False
    IMPORT_ERROR_MSG = str(exc)


def _load_contracts_ast() -> tuple[ast.Module, str, dict[str, ast.ClassDef]]:
    """Parse generated_contracts.py into an AST module, source text, and class map."""
    contracts_file = WORKSPACE_ROOT / "schemas" / "generated_contracts.py"
    source = contracts_file.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(contracts_file))
    classes = {
        node.name: node for node in tree.body if isinstance(node, ast.ClassDef)
    }
    return tree, source, classes


def _extract_class_fields(cls_node: ast.ClassDef) -> dict[str, str]:
    """Return a mapping of annotated attribute names to unparsed type strings."""
    fields: dict[str, str] = {}
    for stmt in cls_node.body:
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
            fields[stmt.target.id] = ast.unparse(stmt.annotation)
    return fields


def _has_future_annotations(tree: ast.Module) -> bool:
    """Return True when the module imports `annotations` from `__future__`."""
    for node in tree.body:
        if (
            isinstance(node, ast.ImportFrom)
            and node.module == "__future__"
            and any(alias.name == "annotations" for alias in node.names)
        ):
            return True
    return False


class TestPythonSyntaxAndPEPQuality(unittest.TestCase):
    """Validates AST compilation, Ruff PEP 8 rules, and Mypy strict annotations."""

    def test_contracts_ast_validity(self) -> None:
        """Validate that schemas/generated_contracts.py parses as valid AST."""
        contracts_file = WORKSPACE_ROOT / "schemas" / "generated_contracts.py"
        self.assertTrue(contracts_file.exists(), "generated_contracts.py must exist")
        content = contracts_file.read_text(encoding="utf-8")
        parsed = ast.parse(content, filename=str(contracts_file))
        self.assertIsInstance(parsed, ast.Module)

    def test_leancert_wrapper_ast_validity(self) -> None:
        """Validate leancert_wrapper.py parses as valid Python AST."""
        leancert_file = (
            WORKSPACE_ROOT
            / "server"
            / "src"
            / "services"
            / "leancert"
            / "leancert_wrapper.py"
        )
        self.assertTrue(leancert_file.exists(), "leancert_wrapper.py must exist")
        content = leancert_file.read_text(encoding="utf-8")
        parsed = ast.parse(content, filename=str(leancert_file))
        self.assertIsInstance(parsed, ast.Module)

    def test_pep8_formatting_and_future_annotations(self) -> None:
        """Enforce <= 88 char lines, zero tabs/trailing spaces, PEP 563 imports."""
        for py_path in ACTIVE_PYTHON_FILES:
            self.assertTrue(py_path.exists(), f"{py_path} must exist")
            content = py_path.read_text(encoding="utf-8")
            tree = ast.parse(content, filename=str(py_path))
            self.assertIsNotNone(
                ast.get_docstring(tree),
                f"{py_path.name} must define a module docstring (PEP 257)",
            )
            self.assertTrue(
                _has_future_annotations(tree),
                f"{py_path.name} must import annotations from __future__",
            )
            for line_no, line in enumerate(content.splitlines(), start=1):
                self.assertLessEqual(
                    len(line),
                    88,
                    f"{py_path.name}:{line_no} exceeds 88-char Ruff ceiling",
                )
                self.assertNotIn(
                    "\t",
                    line,
                    f"{py_path.name}:{line_no} must not contain raw tabs",
                )
                self.assertEqual(
                    line,
                    line.rstrip(),
                    f"{py_path.name}:{line_no} has trailing whitespace",
                )

    def test_pep484_strict_annotations_audit(self) -> None:
        """Enforce mypy strict parameter and return annotations on all functions."""
        for py_path in ACTIVE_PYTHON_FILES:
            content = py_path.read_text(encoding="utf-8")
            tree = ast.parse(content, filename=str(py_path))
            for node in ast.walk(tree):
                if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
                    self.assertIsNotNone(
                        node.returns,
                        f"{py_path.name}:{node.lineno} {node.name}() "
                        "missing return annotation",
                    )
                    all_args = [
                        *node.args.posonlyargs,
                        *node.args.args,
                        *node.args.kwonlyargs,
                    ]
                    for arg in all_args:
                        if arg.arg in ("self", "cls"):
                            continue
                        self.assertIsNotNone(
                            arg.annotation,
                            f"{py_path.name}:{node.lineno} {node.name}({arg.arg}) "
                            "missing parameter annotation",
                        )

    def test_pep561_markers_and_no_type_ignores(self) -> None:
        """Validate PEP 561 py.typed markers and zero type-ignore suppressions."""
        py_typed_targets = [
            WORKSPACE_ROOT / "schemas" / "py.typed",
            WORKSPACE_ROOT
            / "server"
            / "src"
            / "services"
            / "leancert"
            / "py.typed",
        ]
        for marker in py_typed_targets:
            self.assertTrue(marker.exists(), f"{marker} PEP 561 marker must exist")

        forbidden_marker = "# type" + ": ignore"
        for py_path in ACTIVE_PYTHON_FILES:
            content = py_path.read_text(encoding="utf-8")
            self.assertNotIn(
                forbidden_marker,
                content,
                f"{py_path.name} must not contain type-ignore suppressions",
            )

    def test_archived_scripts_ast_validity(self) -> None:
        """Validate that archived scripts in scripts/archive parse cleanly."""
        archive_dir = WORKSPACE_ROOT / "scripts" / "archive"
        for py_path in archive_dir.glob("*.py"):
            content = py_path.read_text(encoding="utf-8")
            parsed = ast.parse(content, filename=str(py_path))
            self.assertIsInstance(parsed, ast.Module)


class TestLeanCertStandaloneWrapper(unittest.TestCase):
    """Validates LeanCert SDK wrapper logic using only Python stdlib."""

    def test_numerical_certificate_and_bounds(self) -> None:
        """Validate deterministic digest, interval checks, and refutations."""
        from server.src.services.leancert.leancert_wrapper import (
            NumericalCertificate,
            evaluate_claim,
            parse_method_kind,
            verify_scalar_bound,
        )

        self.assertEqual(parse_method_kind("interval"), "interval")
        self.assertEqual(parse_method_kind("taylor-model"), "taylor-model")
        self.assertEqual(parse_method_kind("solver"), "solver")
        with self.assertRaises(ValueError):
            parse_method_kind("unsupported")

        cert_a = NumericalCertificate("sin(x) <= 1", 0.0, 1.0, "interval")
        cert_b = NumericalCertificate("sin(x) <= 1", 0.0, 1.0, "interval")
        self.assertEqual(cert_a.certificate_hash, cert_b.certificate_hash)
        self.assertEqual(len(cert_a.certificate_hash), 64)
        self.assertTrue(cert_a.to_dict()["verified"])

        self.assertTrue(verify_scalar_bound(0.5, 0.0, 1.0))
        self.assertFalse(verify_scalar_bound(1.5, 0.0, 1.0))

        ok_res = evaluate_claim("sin(x) <= 1", "taylor-model")
        self.assertTrue(ok_res["verified"])
        bad_res = evaluate_claim("false claim")
        self.assertFalse(bad_res["verified"])

    def test_leancert_cli_main_edge_cases(self) -> None:
        """Validate CLI payload parsing and fail-closed error formatting."""
        from server.src.services.leancert.leancert_wrapper import main

        orig_argv = list(sys.argv)
        try:
            cases: list[tuple[list[str], bool, str | None]] = [
                (["leancert_wrapper.py"], False, "MISSING_PAYLOAD"),
                (["leancert_wrapper.py", "{invalid-json"], False, None),
                (["leancert_wrapper.py", "[]"], False, None),
                (["leancert_wrapper.py", json.dumps({"claim": 123})], False, None),
                (
                    [
                        "leancert_wrapper.py",
                        json.dumps({"claim": "x=x", "method": "x"}),
                    ],
                    False,
                    None,
                ),
                (
                    [
                        "leancert_wrapper.py",
                        json.dumps({"claim": "x^2 >= 0", "method": "interval"}),
                    ],
                    True,
                    None,
                ),
            ]
            for argv, expected_verified, expected_error in cases:
                buf = io.StringIO()
                sys.argv = argv
                with redirect_stdout(buf):
                    main()
                payload = json.loads(buf.getvalue())
                self.assertEqual(payload["verified"], expected_verified)
                if expected_error is not None:
                    self.assertEqual(payload.get("error"), expected_error)
        finally:
            sys.argv = orig_argv


class TestPythonContractsAutonomous(unittest.TestCase):
    """Test suite executing strict boundary checks on generated contracts."""

    def test_result_envelope_success_branch(self) -> None:
        """Validate that ResultEnvelope validates a success payload."""
        if not PYDANTIC_AVAILABLE:
            _, source, classes = _load_contracts_ast()
            fields = _extract_class_fields(classes["ResultEnvelopeSuccess"])
            self.assertEqual(fields.get("ok"), "Literal[True]")
            self.assertIn("correlationId", fields)
            self.assertIn("timestamp", fields)
            self.assertIn("Discriminator('ok')", source)
            return
        adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
        payload: dict[str, Any] = {
            "ok": True,
            "value": {"theorem": "nat_add_zero", "proof": "by rfl"},
            "correlationId": "corr-py-001",
            "timestamp": "2026-11-04T12:00:00Z",
        }
        validated = adapter.validate_python(payload)
        self.assertIsInstance(validated, ResultEnvelopeSuccess)
        self.assertTrue(validated.ok)
        self.assertEqual(validated.correlationId, "corr-py-001")
        self.assertEqual(validated.value["theorem"], "nat_add_zero")

    def test_result_envelope_failure_branch(self) -> None:
        """Validate ResultEnvelope accepts failure payload with RFC 9457 error."""
        if not PYDANTIC_AVAILABLE:
            _, source, classes = _load_contracts_ast()
            fields = _extract_class_fields(classes["ResultEnvelopeFailure"])
            self.assertEqual(fields.get("ok"), "Literal[False]")
            self.assertEqual(fields.get("error"), "SerializedBridgeError")
            self.assertIn("Discriminator('kind')", source)
            return
        adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
        payload: dict[str, Any] = {
            "ok": False,
            "error": {
                "code": "FEATURE_DISABLED",
                "problemType": "https://polyglot.dev/errors/feature-disabled",
                "httpStatus": 503,
                "message": "Feature disabled by policy",
                "details": {"feature": "ENABLE_LEAN_BEAM"},
            },
            "correlationId": "corr-py-002",
            "timestamp": "2026-11-04T12:00:01Z",
        }
        validated = adapter.validate_python(payload)
        self.assertIsInstance(validated, ResultEnvelopeFailure)
        self.assertFalse(validated.ok)
        self.assertEqual(validated.error.httpStatus, 503)
        self.assertEqual(validated.error.code, "FEATURE_DISABLED")
        self.assertEqual(validated.error.details["feature"], "ENABLE_LEAN_BEAM")

    def test_extra_fields_forbidden(self) -> None:
        """Validate that extra='forbid' strictly rejects unknown properties."""
        if not PYDANTIC_AVAILABLE:
            _, source, classes = _load_contracts_ast()
            self.assertIn("PolyglotBaseModel", classes)
            self.assertIn("extra='forbid'", source)
            openapi_path = WORKSPACE_ROOT / "schemas" / "openapi.json"
            openapi = json.loads(openapi_path.read_text(encoding="utf-8"))
            schemas = openapi["components"]["schemas"]
            self.assertFalse(schemas["LeanExecuteRequest"]["additionalProperties"])
            return
        with self.assertRaises(ValidationError) as ctx:
            LeanExecuteRequest.model_validate(
                {
                    "code": "theorem t : True := trivial",
                    "timeoutMs": 5000,
                    "unauthorized_extra": "injected_payload",
                }
            )
        self.assertIn("extra_forbidden", str(ctx.exception))

    def test_frozen_semantics_prevent_mutation(self) -> None:
        """Validate that frozen=True prevents mutation of attributes."""
        if not PYDANTIC_AVAILABLE:
            _, source, classes = _load_contracts_ast()
            self.assertIn("frozen=True", source)
            self.assertIn("validate_assignment=True", source)
            self.assertIn("strict=True", source)
            self.assertIn("LeanExecuteRequest", classes)
            return
        req = LeanExecuteRequest(code="theorem t : True := trivial", timeoutMs=5000)
        with self.assertRaises(ValidationError):
            req.code = "mutated_code"

    def test_rfc9457_problem_details_and_proof_outcome(self) -> None:
        """Validate SerializedBridgeError, ProblemDetails, and ProofOutcome."""
        if not PYDANTIC_AVAILABLE:
            _, _, classes = _load_contracts_ast()
            bridge_fields = _extract_class_fields(classes["SerializedBridgeError"])
            pd_fields = _extract_class_fields(classes["ProblemDetails"])
            self.assertEqual(bridge_fields.get("httpStatus"), "int")
            self.assertEqual(bridge_fields.get("code"), "str")
            self.assertIn("correlationId", pd_fields)
            self.assertIn("status", pd_fields)
            return
        err = SerializedBridgeError(
            code="RATE_LIMIT_EXCEEDED",
            problemType="https://polyglot.dev/errors/rate-limit-exceeded",
            httpStatus=429,
            message="Too many requests",
            details={"retryAfterSeconds": 60},
        )
        self.assertEqual(err.httpStatus, 429)
        self.assertEqual(err.details["retryAfterSeconds"], 60)

        pd = ProblemDetails(
            type="https://polyglot.dev/errors/invalid-json",
            title="Invalid JSON",
            status=400,
            detail="Bad payload",
            correlationId="corr-py-003",
        )
        self.assertEqual(pd.status, 400)
        outcome_adapter: TypeAdapter[Any] = TypeAdapter(ProofOutcome)
        preflight = outcome_adapter.validate_python(
            {
                "kind": "preflight",
                "certificationTier": "SYNTAX_ONLY_UNVERIFIED",
                "verified": False,
                "syntaxValid": True,
                "sorryFree": True,
                "reason": "Syntax only",
            }
        )
        self.assertFalse(preflight.verified)

    def test_domain_model_boundaries(self) -> None:
        """Validate ProofReuse and ConfigProposal domain schemas."""
        if not PYDANTIC_AVAILABLE:
            _, _, classes = _load_contracts_ast()
            query_fields = _extract_class_fields(classes["ProofReuseQuery"])
            self.assertIn("goal", query_fields)
            self.assertIn("leanToolchain", query_fields)
            contracts_path = WORKSPACE_ROOT / "schemas" / "contracts.json"
            contracts_json = json.loads(contracts_path.read_text(encoding="utf-8"))
            self.assertIn("ConfigProposal", contracts_json)
            return
        query = ProofReuseQuery(goal="n + 0 = n", leanToolchain="v4.35.0")
        self.assertEqual(query.goal, "n + 0 = n")
        with self.assertRaises(ValidationError):
            ProofReuseQuery(
                goal="n + 0 = n",
                leanToolchain="v4.35.0",
                minSimilarity=1.5,
            )

        proposal = ConfigProposal(
            id="prop-1",
            title="Enable Translation Fidelity",
            rationale="High benchmark confidence",
            source="benchmark",
            changes=[
                ConfigChange.model_validate(
                    {
                        "flag": "ENABLE_TRANSLATION_FIDELITY",
                        "from": False,
                        "to": True,
                    }
                )
            ],
            confidence="high",
            createdAt="2026-11-04T12:00:00Z",
        )
        self.assertEqual(proposal.confidence, "high")
        self.assertEqual(len(proposal.changes), 1)
        self.assertEqual(proposal.changes[0].from_val, False)
        self.assertEqual(proposal.changes[0].to, True)


def run_contract_verification() -> int:
    """Run all contract parity test cases and report results cleanly.

    Returns:
        0 if all tests pass, 1 otherwise.
    """
    mode = "pydantic-v2-runtime" if PYDANTIC_AVAILABLE else "stdlib-ast-parity"
    print(f"\n--- Running Autonomous Python Contract Parity Suite ({mode}) ---")
    suite = unittest.TestSuite()
    loader = unittest.defaultTestLoader
    suite.addTests(loader.loadTestsFromTestCase(TestPythonSyntaxAndPEPQuality))
    suite.addTests(loader.loadTestsFromTestCase(TestLeanCertStandaloneWrapper))
    suite.addTests(loader.loadTestsFromTestCase(TestPythonContractsAutonomous))
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    if result.wasSuccessful():
        print(
            "✓ All Python boundary & PEP contracts verified successfully "
            f"({mode}, 100% pass).\n"
        )
        return 0
    print(
        f"✗ Python contract verification failed with "
        f"{len(result.errors)} errors, {len(result.failures)} failures.\n"
    )
    return 1


if __name__ == "__main__":
    sys.exit(run_contract_verification())
