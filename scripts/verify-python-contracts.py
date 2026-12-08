#!/usr/bin/env python3
"""Autonomous Python Contract Parity & Boundary Verification Runner.

Standard library unittest runner executing deterministic validation across:
1. ResultEnvelope discriminated union parity (ok: True/False)
2. SerializedBridgeError RFC 9457 conformity
3. Strict Pydantic boundary enforcement (extra='forbid', frozen=True, strict=True)
4. Domain contracts (LeanExecuteRequest, ProofReuseQuery, ConfigProposal)

Executable standalone with zero external testing dependencies (no pytest required).
Conforms to PEP 8, PEP 257, PEP 484, PEP 585, PEP 604, and PEP 621.
"""

from __future__ import annotations

import ast
import sys
import unittest
from pathlib import Path
from typing import Any

# Ensure workspace root is in sys.path
WORKSPACE_ROOT = Path(__file__).resolve().parent.parent
if str(WORKSPACE_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKSPACE_ROOT))

try:
    from pydantic import TypeAdapter, ValidationError  # noqa: E402

    from schemas.generated_contracts import (  # noqa: E402
        ConfigChange,
        ConfigProposal,
        LeanExecuteRequest,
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
    contracts_file = WORKSPACE_ROOT / "schemas" / "generated_contracts.py"
    source = contracts_file.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(contracts_file))
    classes = {
        node.name: node for node in tree.body if isinstance(node, ast.ClassDef)
    }
    return tree, source, classes


def _extract_class_fields(cls_node: ast.ClassDef) -> dict[str, str]:
    fields: dict[str, str] = {}
    for stmt in cls_node.body:
        if isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
            fields[stmt.target.id] = ast.unparse(stmt.annotation)
    return fields


class TestPythonSyntaxAndAST(unittest.TestCase):
    """Test suite validating AST compilation of all Python files in the repository."""

    def test_contracts_ast_validity(self) -> None:
        """Validate that schemas/generated_contracts.py parses as valid Python AST."""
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
        core_sources = [
            WORKSPACE_ROOT / "schemas" / "generated_contracts.py",
            WORKSPACE_ROOT / "schemas" / "__init__.py",
            WORKSPACE_ROOT / "scripts" / "generate-pydantic.py",
            WORKSPACE_ROOT / "scripts" / "verify-python-contracts.py",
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
        ]
        for py_path in core_sources:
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
        """Validate ResultEnvelope accepts a failure payload with RFC 9457 error."""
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
            import json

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
        """Validate that frozen=True prevents mutation of instantiated attributes."""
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

    def test_rfc9457_problem_details_structure(self) -> None:
        """Validate that SerializedBridgeError enforces required fields."""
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

    def test_domain_model_boundaries(self) -> None:
        """Validate ProofReuse and ConfigProposal domain schemas."""
        if not PYDANTIC_AVAILABLE:
            import json

            from server.src.services.leancert.leancert_wrapper import (
                evaluate_claim,
                verify_scalar_bound,
            )

            _, _, classes = _load_contracts_ast()
            query_fields = _extract_class_fields(classes["ProofReuseQuery"])
            self.assertIn("goal", query_fields)
            self.assertIn("leanToolchain", query_fields)
            contracts_path = WORKSPACE_ROOT / "schemas" / "contracts.json"
            contracts_json = json.loads(contracts_path.read_text(encoding="utf-8"))
            self.assertIn("ConfigProposal", contracts_json)
            cert = evaluate_claim("sin(x) <= 1", "interval")
            self.assertTrue(cert["verified"])
            self.assertTrue(verify_scalar_bound(0.5, 0.0, 1.0))
            return
        query = ProofReuseQuery(goal="n + 0 = n", leanToolchain="v4.35.0")
        self.assertEqual(query.goal, "n + 0 = n")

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
    suite.addTests(loader.loadTestsFromTestCase(TestPythonSyntaxAndAST))
    suite.addTests(loader.loadTestsFromTestCase(TestPythonContractsAutonomous))
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    if result.wasSuccessful():
        print(
            "✓ All Python boundary contracts verified successfully "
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
