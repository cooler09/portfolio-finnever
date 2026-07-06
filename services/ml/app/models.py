"""Pydantic v2 request/response models for the Finnever ML service.

Money is always integer CENTS (matches the TypeScript @finnever/types contract
and the Postgres BIGINT columns). Never introduce floats for currency.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# --- Lead scoring -----------------------------------------------------------

# Intent mirrors the API's lead payload (`intent` on POST /leads). Keep the
# literal set in sync with @finnever/types if it grows.
LeadIntent = Literal["tour", "question", "offer"]
LeadBand = Literal["hot", "warm", "cold"]


class LeadFeatures(BaseModel):
    """Non-protected, behavior/context signals extracted from a captured lead.

    FAIR HOUSING: only product-intent and engagement signals belong here.
    See scoring.py for the full note on prohibited features.
    """

    intent: LeadIntent
    channel: str = Field(description="Acquisition channel, e.g. 'web', 'referral'.")
    has_phone: bool = Field(description="Did the lead share a phone number?")
    message_len: int = Field(default=0, ge=0, description="Length of the lead's message in chars.")
    listing_price_cents: int = Field(ge=0, description="List price of the subject listing, in cents.")
    days_on_market: int = Field(ge=0, description="Days the listing has been live.")


class LeadScore(BaseModel):
    """Transparent 0-100 lead score with a human-readable rationale."""

    score: int = Field(ge=0, le=100)
    band: LeadBand
    reason: str


# --- AVM (automated valuation model) ----------------------------------------


class AvmRequest(BaseModel):
    property_type: str = Field(description="e.g. 'condo', 'coop', 'townhouse', 'rental'.")
    beds: int = Field(ge=0)
    baths: float = Field(ge=0)
    sqft: int | None = Field(default=None, ge=0)
    neighborhood: str | None = None
    lng: float
    lat: float


class AvmResponse(BaseModel):
    estimate_cents: int = Field(ge=0)
    low_cents: int = Field(ge=0)
    high_cents: int = Field(ge=0)
    confidence: float = Field(ge=0.0, le=1.0)
    method: str = Field(description="Which valuation method produced this estimate.")
