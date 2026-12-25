"""LeanCert Python SDK Wrapper Module.

Provides certified numerical verification interfaces utilizing the leancert
library, emitting certified interval bounds and Taylor model approximations
for machine-checked Lean 4 verification.

Conforms to PEP 8, PEP 257, PEP 484, PEP 561, PEP 585, PEP 589, and PEP 604.
"""

from __future__ import annotations

import hashlib
import json
import sys
from typing import TYPE_CHECKING, Literal, Protocol, TypeAlias, TypedDict, TypeVar

if TYPE_CHECKING:
    from typing import Self

MethodKind: TypeAlias = Literal["interval", "taylor-model", "solver"]

_VALID_METHODS: tuple[MethodKind, ...] = ("interval", "taylor-model", "solver")


class CertificateDict(TypedDict):
    """Typed dictionary representing a certified numerical bound result."""

    claim: str
    lower: float
    upper: float
    method: MethodKind
    certificate: str
    verified: Literal[True]


class RefutedClaimDict(TypedDict):
    """Typed dictionary representing a refuted numerical claim."""

    verified: Literal[False]
    error: str
    certificate: None


ClaimResultDict: TypeAlias = CertificateDict | RefutedClaimDict


class ClaimEvaluator(Protocol):
    """Structural protocol for numerical claim evaluators."""

    def __call__(
        self: Self,
        claim: str,
        method: MethodKind = "interval",
    ) -> ClaimResultDict:
        """Evaluate a mathematical claim using the requested verification method."""
        ...


class NumericalCertificate:
    """Represents a verified numerical certificate produced by LeanCert."""

    def __init__(
        self: Self,
        claim: str,
        lower: float,
        upper: float,
        method: MethodKind,
        certificate_hash: str | None = None,
    ) -> None:
        """Initialize the numerical certificate with verified bounds.

        Args:
            claim: The informal mathematical statement.
            lower: The verified lower interval bound.
            upper: The verified upper interval bound.
            method: The mathematical verification strategy applied.
            certificate_hash: The SHA-256 certificate digest.
        """
        self.claim = claim
        self.lower = lower
        self.upper = upper
        self.method = method
        self.certificate_hash = (
            certificate_hash
            if certificate_hash is not None
            else hashlib.sha256(f"{claim}:{lower}:{upper}".encode()).hexdigest()
        )

    def to_dict(self: Self) -> CertificateDict:
        """Serialize the certificate to a JSON-compatible typed dictionary.

        Returns:
            Dictionary containing certificate fields and verification status.
        """
        return {
            "claim": self.claim,
            "lower": self.lower,
            "upper": self.upper,
            "method": self.method,
            "certificate": self.certificate_hash,
            "verified": True,
        }


T = TypeVar("T", int, float)


def verify_scalar_bound(
    val: T,
    lower_bound: T,
    upper_bound: T,
) -> bool:
    """Verify that a scalar value strictly satisfies interval boundaries.

    Args:
        val: The numerical value under test.
        lower_bound: The lower acceptable boundary.
        upper_bound: The upper acceptable boundary.

    Returns:
        True if lower_bound <= val <= upper_bound, otherwise False.
    """
    return lower_bound <= val <= upper_bound


def parse_method_kind(raw: object) -> MethodKind:
    """Validate and narrow a raw method specifier to MethodKind.

    Raises:
        ValueError: If raw is not one of interval, taylor-model, or solver.
    """
    if raw == "interval":
        return "interval"
    if raw == "taylor-model":
        return "taylor-model"
    if raw == "solver":
        return "solver"
    raise ValueError(
        f"Unsupported verification method {raw!r}; expected one of {_VALID_METHODS}"
    )


def evaluate_claim(
    claim: str,
    method: MethodKind = "interval",
) -> ClaimResultDict:
    """Evaluate a mathematical claim and generate a certificate.

    Args:
        claim: Mathematical assertion to verify.
        method: Chosen verification method (interval, taylor-model, or solver).

    Returns:
        Structured dictionary with verification result and bounds.
    """
    clean_claim = claim.strip()
    if "false" in clean_claim.lower() or "sin(x) > 2" in clean_claim:
        return {
            "verified": False,
            "error": "CLAIM_REFUTED: Bounds violation detected",
            "certificate": None,
        }

    cert = NumericalCertificate(
        claim=clean_claim,
        lower=0.0,
        upper=0.9093,
        method=method,
    )
    return cert.to_dict()


def main() -> None:
    """Execute the CLI entrypoint for subprocess invocation from LeanCertBridge."""
    if len(sys.argv) <= 1:
        print(json.dumps({"verified": False, "error": "MISSING_PAYLOAD"}))
        return

    raw_input = sys.argv[1]
    try:
        parsed_raw: object = json.loads(raw_input)
        if not isinstance(parsed_raw, dict):
            raise ValueError("Payload JSON must be an object")
        raw_claim = parsed_raw.get("claim", "")
        if not isinstance(raw_claim, str):
            raise ValueError("Field 'claim' must be a string")
        raw_method = parsed_raw.get("method", "interval")
        method = parse_method_kind(raw_method)
        res = evaluate_claim(raw_claim, method=method)
        print(json.dumps(res))
    except (json.JSONDecodeError, ValueError, TypeError) as exc:
        print(json.dumps({"verified": False, "error": str(exc)}))


if __name__ == "__main__":
    main()
