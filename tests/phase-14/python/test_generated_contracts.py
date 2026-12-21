"""Python Contract Parity, Pydantic Boundary & Hypothesis Property Tests.

Validates:
1. ResultEnvelope discriminated union validates success and failure branches
2. Extra unknown fields raise ValidationError (extra='forbid')
3. Frozen semantics prevent attribute mutation
4. Hypothesis property-based fuzzing across ProofOutcome, ResultEnvelope,
   ProofReuseQuery, LeanExecuteRequest, and leancert_wrapper invariants
"""

from __future__ import annotations

import json
import sys
from typing import TYPE_CHECKING

import pytest
from hypothesis import given
from hypothesis import strategies as st
from pydantic import TypeAdapter, ValidationError

from schemas.generated_contracts import (
    LeanExecuteRequest,
    NumericBounds,
    ProblemDetails,
    ProofOutcome,
    ProofReuseQuery,
    ResultEnvelope,
)
from server.src.services.leancert.leancert_wrapper import (
    NumericalCertificate,
    evaluate_claim,
    parse_method_kind,
    verify_scalar_bound,
)

if TYPE_CHECKING:
    from typing import Any


def test_result_envelope_success_branch() -> None:
    """Validate that ResultEnvelope accepts valid ok: True branch."""
    adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
    payload: dict[str, Any] = {
        "ok": True,
        "value": {"theorem": "nat_add_zero", "proof": "by rfl"},
        "correlationId": "corr-py-001",
        "timestamp": "2026-11-03T12:00:00Z",
    }
    validated = adapter.validate_python(payload)
    assert validated.ok is True
    assert validated.correlationId == "corr-py-001"
    assert validated.value["theorem"] == "nat_add_zero"


def test_result_envelope_failure_branch() -> None:
    """Validate ResultEnvelope accepts ok: False branch with SerializedBridgeError."""
    adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
    payload: dict[str, Any] = {
        "ok": False,
        "error": {
            "code": "FEATURE_DISABLED",
            "problemType": "https://polyglot.dev/errors/feature-disabled",
            "httpStatus": 503,
            "message": "Disabled by policy",
            "details": {"feature": "ENABLE_LEAN_BEAM"},
        },
        "correlationId": "corr-py-002",
        "timestamp": "2026-11-03T12:00:01Z",
    }
    validated = adapter.validate_python(payload)
    assert validated.ok is False
    assert validated.error.httpStatus == 503
    assert validated.error.code == "FEATURE_DISABLED"


def test_extra_forbidden_raises_validation_error() -> None:
    """Validate that extra='forbid' rejects unexpected fields."""
    with pytest.raises(ValidationError) as exc_info:
        LeanExecuteRequest.model_validate(
            {
                "code": "theorem t : True := trivial",
                "timeoutMs": 5000,
                "unrecognized_field": "illegal_payload",
            }
        )
    assert "extra_forbidden" in str(exc_info.value)


def test_frozen_semantics_prevent_mutation() -> None:
    """Validate frozen=True prevents modifying attributes."""
    req = LeanExecuteRequest(code="theorem t : True := trivial", timeoutMs=5000)
    with pytest.raises(ValidationError):
        req.code = "mutated_code"


@given(
    code=st.text(min_size=1, max_size=200),
    timeout_ms=st.integers(min_value=1_000, max_value=30_000),
)
def test_property_lean_execute_request_roundtrip(
    code: str, timeout_ms: int
) -> None:
    """Verify valid LeanExecuteRequest preserves fields and JSON roundtrip."""
    req = LeanExecuteRequest(code=code, timeoutMs=timeout_ms)
    assert req.code == code
    assert req.timeoutMs == timeout_ms
    restored = LeanExecuteRequest.model_validate_json(req.model_dump_json())
    assert restored == req


@given(
    lower=st.floats(
        allow_nan=False, allow_infinity=False, min_value=-1e6, max_value=1e6
    ),
    upper=st.floats(
        allow_nan=False, allow_infinity=False, min_value=-1e6, max_value=1e6
    ),
)
def test_property_numeric_bounds_and_scalar_check(
    lower: float, upper: float
) -> None:
    """Verify NumericBounds serializes and verify_scalar_bound matches <=."""
    lo, hi = (lower, upper) if lower <= upper else (upper, lower)
    bounds = NumericBounds(lower=lo, upper=hi)
    assert bounds.lower == lo
    assert bounds.upper == hi
    assert verify_scalar_bound(lo, lo, hi) is True
    assert verify_scalar_bound(hi, lo, hi) is True
    mid = (lo + hi) / 2.0
    if lo <= mid <= hi:
        assert verify_scalar_bound(mid, lo, hi) is True


@given(
    status=st.integers(min_value=400, max_value=599),
    corr=st.text(min_size=1, max_size=40),
    detail=st.text(min_size=1, max_size=120),
)
def test_property_problem_details_and_proof_outcome_discrimination(
    status: int, corr: str, detail: str
) -> None:
    """Verify ProblemDetails and ProofOutcome discriminate and reject extras."""
    pd = ProblemDetails(
        type="https://polyglot.dev/errors/validation",
        title="Validation Error",
        status=status,
        detail=detail,
        correlationId=corr,
    )
    assert pd.status == status
    adapter: TypeAdapter[Any] = TypeAdapter(ProofOutcome)
    outcome = adapter.validate_python(
        {
            "kind": "numeric-certificate",
            "certificationTier": "NUMERIC_CERTIFICATE_UNVERIFIED",
            "verified": False,
            "certificate": corr,
            "methodUsed": "interval",
        }
    )
    assert outcome.verified is False
    assert outcome.certificationTier == "NUMERIC_CERTIFICATE_UNVERIFIED"

    res = evaluate_claim("sin(x) <= 1", "interval")
    assert res["verified"] is True
    refuted = evaluate_claim("false claim")
    assert refuted["verified"] is False


@given(
    ok=st.booleans(),
    corr=st.text(min_size=1, max_size=40),
    ts=st.text(min_size=1, max_size=32),
    msg=st.text(min_size=1, max_size=80),
)
def test_property_result_envelope_discriminated_roundtrip(
    ok: bool, corr: str, ts: str, msg: str
) -> None:
    """Verify ResultEnvelope discriminates on 'ok' and roundtrips via JSON."""
    adapter: TypeAdapter[Any] = TypeAdapter(ResultEnvelope)
    payload: dict[str, Any] = (
        {"ok": True, "value": {"msg": msg}, "correlationId": corr, "timestamp": ts}
        if ok
        else {
            "ok": False,
            "error": {
                "code": "INTERNAL_SERVER_ERROR",
                "problemType": "https://polyglot.dev/errors/internal-server-error",
                "httpStatus": 500,
                "message": msg,
                "details": {},
            },
            "correlationId": corr,
            "timestamp": ts,
        }
    )
    parsed = adapter.validate_python(payload)
    assert parsed.ok is ok
    assert parsed.correlationId == corr
    roundtripped = adapter.validate_json(parsed.model_dump_json())
    assert roundtripped.ok is ok
    assert roundtripped.correlationId == corr


@given(
    goal=st.text(min_size=1, max_size=120),
    toolchain=st.text(min_size=1, max_size=32),
    similarity=st.floats(
        allow_nan=False, allow_infinity=False, min_value=0.0, max_value=1.0
    ),
)
def test_property_proof_reuse_query_similarity_bounds(
    goal: str, toolchain: str, similarity: float
) -> None:
    """Verify ProofReuseQuery enforces [0, 1] similarity bounds."""
    query = ProofReuseQuery(
        goal=goal,
        leanToolchain=toolchain,
        minSimilarity=similarity,
    )
    assert query.minSimilarity == similarity
    with pytest.raises(ValidationError):
        ProofReuseQuery(
            goal=goal,
            leanToolchain=toolchain,
            minSimilarity=1.01,
        )


@given(
    claim=st.text(min_size=1, max_size=100),
    method=st.sampled_from(["interval", "taylor-model", "solver"]),
)
def test_property_numerical_certificate_deterministic_digest(
    claim: str, method: str
) -> None:
    """Verify NumericalCertificate emits deterministic 64-char SHA-256."""
    parsed_method = parse_method_kind(method)
    cert_a = NumericalCertificate(claim, 0.0, 1.0, parsed_method)
    cert_b = NumericalCertificate(claim, 0.0, 1.0, parsed_method)
    assert cert_a.certificate_hash == cert_b.certificate_hash
    assert len(cert_a.certificate_hash) == 64


def test_leancert_wrapper_cli_main(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """Exercise leancert_wrapper.main() across valid, invalid, and missing inputs."""
    monkeypatch.setattr(sys, "argv", ["leancert_wrapper.py"])
    from server.src.services.leancert.leancert_wrapper import main

    main()
    assert json.loads(capsys.readouterr().out)["error"] == "MISSING_PAYLOAD"

    monkeypatch.setattr(sys, "argv", ["leancert_wrapper.py", "{not-json"])
    main()
    assert json.loads(capsys.readouterr().out)["verified"] is False

    monkeypatch.setattr(
        sys,
        "argv",
        ["leancert_wrapper.py", json.dumps({"claim": "x^2 >= 0", "method": "bad"})],
    )
    main()
    assert json.loads(capsys.readouterr().out)["verified"] is False

    monkeypatch.setattr(
        sys,
        "argv",
        [
            "leancert_wrapper.py",
            json.dumps({"claim": "x^2 >= 0", "method": "interval"}),
        ],
    )
    main()
    payload = json.loads(capsys.readouterr().out)
    assert payload["verified"] is True
    assert payload["method"] == "interval"
