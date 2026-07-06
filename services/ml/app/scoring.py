"""Rules-based lead scoring.

Today this is a fully TRANSPARENT, deterministic heuristic: every point is
explained in the returned `reason`. That transparency is a feature, not a
placeholder — an interpretable baseline is the right default for a system that
routes humans to human agents, and it gives us a control to A/B any future model
against.

TODO (Feature 05 — docs/features/05-*.md): augment or replace this with either
a trained classifier (scikit-learn, calibrated on labeled lead → close outcomes)
or a Claude Haiku classification pass over the free-text message + context. The
API's lead-triage consumer calls this service on `lead.captured` and writes the
resulting score/band back to Postgres (leads.score, leads.score_reason).

FAIR HOUSING (Fair Housing Act, HUD guidance on tenant screening/ad targeting):
NEVER score on protected-class attributes or their proxies. Prohibited inputs
include race, color, national origin, religion, sex, familial status, and
disability — AND proxies for them such as ZIP code / neighborhood as a race
proxy, surname or language as a national-origin proxy, or "great for families /
adults only" style familial-status hints. This model uses only product intent
(tour/offer/question), engagement (contactability, message effort), and
listing context (price band, days on market). Keep it that way.
"""

from __future__ import annotations

from .models import LeadBand, LeadFeatures, LeadScore

# Point values per intent. An offer is a strong buying signal; a bare question
# is the weakest.
_INTENT_POINTS: dict[str, int] = {"offer": 40, "tour": 30, "question": 10}


def _band_for(score: int) -> LeadBand:
    if score >= 70:
        return "hot"
    if score >= 40:
        return "warm"
    return "cold"


def score_lead(features: LeadFeatures) -> LeadScore:
    """Score a lead 0-100 and map it to a hot/warm/cold band.

    The scoring is additive and clamped; each contributing factor is appended to
    a human-readable rationale so agents (and auditors) can see exactly why a
    lead landed where it did.
    """

    reasons: list[str] = []

    # Base score so that even a minimal lead is non-zero.
    score = 20
    reasons.append("base 20")

    # Intent is the dominant signal.
    intent_pts = _INTENT_POINTS[features.intent]
    score += intent_pts
    reasons.append(f"intent={features.intent} +{intent_pts}")

    # Contactability: a phone number materially raises conversion odds.
    if features.has_phone:
        score += 15
        reasons.append("has phone +15")

    # Message effort: longer messages signal genuine interest, up to a cap so a
    # wall of text can't dominate. ~1 point per 20 chars, max 15.
    msg_pts = min(15, features.message_len // 20)
    if msg_pts:
        score += msg_pts
        reasons.append(f"message effort +{msg_pts}")

    # Recency: fresh listings convert faster; reward acting on new inventory.
    if features.days_on_market <= 7:
        score += 10
        reasons.append("fresh listing (<=7d) +10")
    elif features.days_on_market <= 30:
        score += 5
        reasons.append("recent listing (<=30d) +5")

    # Small price-band factor: higher-value listings warrant faster human
    # follow-up. This is a coarse business-priority nudge, not a demographic
    # signal. Thresholds in cents: $2M and $1M.
    if features.listing_price_cents >= 200_000_000:
        score += 8
        reasons.append("premium price band +8")
    elif features.listing_price_cents >= 100_000_000:
        score += 4
        reasons.append("upper price band +4")

    # Clamp into the valid range.
    score = max(0, min(100, score))
    band = _band_for(score)

    return LeadScore(score=score, band=band, reason="; ".join(reasons))
