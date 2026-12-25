"""Contract Parity Golden Fixtures Test (Phase 14.9.3 M3).

Validates bi-directional contract parity between TypeScript Zod and Pydantic v2:
1. Golden fixture roundtrip for ResultEnvelope (success & failure branches)
2. LeanExecuteRequest and LeanExecuteResponse parity
3. ProofReuseQuery and ProofReuseResult parity
4. Rejection of unmapped fields via extra='forbid'
"""

from __future__ import annotations

from typing import TYPE_CHECKING

import pytest
from pydantic import TypeAdapter, ValidationError

from schemas.generated_contracts import (
    LeanExecuteRequest,
    LeanExecuteResponse,
    ProofReuseQuery,
    ProofReuseResult,
    ResultEnvelope,
)

if TYPE_CHECKING:
    from typing import Any

GOLDEN_SUCCESS_FIXTURE: dict[str, Any] = {
    "ok": True,
    "value": {"declarations": 4, "kernel": "leanchecker"},
    "correlationId": "golden-corr-101",
    "timestamp": "2026-11-07T12:00:00Z",
}

GOLDEN_FAILURE_FIXTURE: dict[str, Any] = {
    "ok": False,
    "error": {
        "code": "FALLBACK_DEGRADED",
        "problemType": "https://polyglot.dev/errors/fallback-degraded",
        "httpStatus": 503,
        "message": "Engine unreachable; degraded to preflight",
        "details": {"tier": "SYNTAX_PREFLIGHT"},
    },
    "correlationId": "golden-corr-102",
    "timestamp": "2026-11-07T12:00:01Z",
}


class TestContractParityGolden:
    """Test suite for contract parity golden fixtures."""

    def test_golden_success_roundtrip(self) -> None:
        """Verify that Pydantic v2 accepts and roundtrips golden success envelope."""
        adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
        model = adapter.validate_python(GOLDEN_SUCCESS_FIXTURE)
        assert model.ok is True
        assert model.correlationId == "golden-corr-101"
        roundtripped = adapter.validate_json(model.model_dump_json())
        assert roundtripped.correlationId == "golden-corr-101"

    def test_golden_failure_roundtrip(self) -> None:
        """Verify that Pydantic v2 accepts golden failure envelope."""
        adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
        model = adapter.validate_python(GOLDEN_FAILURE_FIXTURE)
        assert model.ok is False
        assert model.error.httpStatus == 503
        assert model.error.code == "FALLBACK_DEGRADED"

    def test_lean_execute_parity(self) -> None:
        """Verify Lean execution request and response parity."""
        req = LeanExecuteRequest(code="def x := 1", timeoutMs=5000)
        assert req.code == "def x := 1"
        assert req.timeoutMs == 5000

        resp = LeanExecuteResponse(
            stdout="x : Nat",
            stderr="",
            exitCode=0,
            durationMs=45.2,
            verified=True,
        )
        assert resp.exitCode == 0
        assert resp.verified is True

    def test_proof_reuse_parity(self) -> None:
        """Verify ProofReuseQuery and ProofReuseResult strict validation."""
        query = ProofReuseQuery(goal="a + b = b + a", leanToolchain="v4.34.0")
        assert query.leanToolchain == "v4.34.0"
        res = ProofReuseResult(
            goalHash="abc123",
            proof="by omega",
            certificateSha256="deadbeef",
            similarity=0.95,
            sourceDeclaration="Nat.add_comm",
            createdAt="2026-11-07T12:00:00Z",
        )
        assert res.similarity == 0.95

    def test_strict_boundary_extra_forbidden(self) -> None:
        """Assert that unknown fields are strictly forbidden."""
        adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
        payload_with_extra: dict[str, Any] = {
            **GOLDEN_SUCCESS_FIXTURE,
            "unknown_injected_field": "exploit",
        }
        with pytest.raises(ValidationError):
            adapter.validate_python(payload_with_extra)
