"""Naive automated valuation model (AVM).

This is a comparables-style heuristic: a hand-set price-per-square-foot table by
NYC neighborhood, applied to the subject's square footage. It is intentionally
simple and honest about its uncertainty (wide band, modest confidence).

TODO: replace with a real AVM — a spatially-aware regression/GBM trained on
recorded sales (ACRIS) and active comps, with a properly calibrated confidence
interval. Treat the output as decision SUPPORT for pricing conversations, never
as a number to transact against.

CAUTIONARY TALE — Zillow Offers: in 2021 Zillow wound down its iBuying business
and wrote down hundreds of millions of dollars after its AVM systematically
over-predicted home values in a fast-moving market. The lesson: an AVM feeding a
balance sheet (buying homes at model price) turns model error into direct
financial loss. Finnever uses the AVM only for insight/context around a listing,
not to automatically buy inventory.
"""

from __future__ import annotations

from .models import AvmRequest, AvmResponse

# Rough asking price per square foot, in whole US dollars, by NYC neighborhood.
# Order-of-magnitude figures for a demo; NOT market-calibrated. Keys are matched
# case-insensitively (see `_ppsf_for`).
_PPSF_BY_NEIGHBORHOOD: dict[str, int] = {
    "soho": 2200,
    "tribeca": 2400,
    "west village": 2100,
    "upper east side": 1500,
    "upper west side": 1450,
    "williamsburg": 1300,
    "long island city": 1200,
    "chelsea": 1700,
    "harlem": 950,
    "park slope": 1250,
    "boerum hill": 1200,
    "financial district": 1350,
}

# Citywide fallback price-per-sqft when neighborhood is unknown/unlisted.
_DEFAULT_PPSF = 1300

# When sqft is missing, approximate livable area from bed count. A studio (0
# beds) is ~500 sqft; each bedroom adds ~450 sqft.
_STUDIO_SQFT = 500
_SQFT_PER_BED = 450

# Estimate band half-width and reported confidence.
_BAND = 0.12


def _ppsf_for(neighborhood: str | None) -> tuple[int, bool]:
    """Return (price_per_sqft, matched_a_named_neighborhood)."""
    if neighborhood:
        ppsf = _PPSF_BY_NEIGHBORHOOD.get(neighborhood.strip().lower())
        if ppsf is not None:
            return ppsf, True
    return _DEFAULT_PPSF, False


def estimate(req: AvmRequest) -> AvmResponse:
    """Produce a rough valuation with a symmetric +/-12% band.

    Confidence is higher when we both know the neighborhood and have real square
    footage (rather than a bed-count fallback).
    """

    ppsf, named = _ppsf_for(req.neighborhood)

    if req.sqft and req.sqft > 0:
        sqft = req.sqft
        used_sqft = True
    else:
        sqft = _STUDIO_SQFT + _SQFT_PER_BED * req.beds
        used_sqft = False

    # Dollars -> cents.
    estimate_cents = ppsf * sqft * 100
    low_cents = int(estimate_cents * (1 - _BAND))
    high_cents = int(estimate_cents * (1 + _BAND))

    # Confidence: baseline 0.5, +0.2 for a known neighborhood, +0.15 for real
    # square footage. Coarse and deliberately unflashy.
    confidence = 0.5 + (0.2 if named else 0.0) + (0.15 if used_sqft else 0.0)

    method = "ppsf-comps" + ("" if used_sqft else "/bed-fallback")

    return AvmResponse(
        estimate_cents=estimate_cents,
        low_cents=low_cents,
        high_cents=high_cents,
        confidence=round(confidence, 2),
        method=method,
    )
