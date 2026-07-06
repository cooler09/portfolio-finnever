"""Finnever ML service — FastAPI entrypoint.

TypeScript owns the product surface; this Python service owns the data/ML
surface (lead scoring, AVM, and — later — ETL into ClickHouse). It is deployed
OUTSIDE the pnpm workspace and called over HTTP by @finnever/api.

Run (defaults to ML_PORT, 8000):
    uvicorn app.main:app --reload --port 8000
"""

from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .avm import estimate
from .models import AvmRequest, AvmResponse, LeadFeatures, LeadScore
from .scoring import score_lead

# Load the single monorepo-root .env (services/ml/app/main.py -> repo root is
# three levels up). Real deploys inject env directly; load_dotenv is a dev
# convenience and never overrides already-set process env.
_REPO_ROOT_ENV = Path(__file__).resolve().parents[3] / ".env"
load_dotenv(dotenv_path=_REPO_ROOT_ENV, override=False)

# Read but don't bind here — uvicorn owns the actual port. Surfaced for the run
# comment above and any future self-hosting.
ML_PORT = int(os.getenv("ML_PORT", "8000"))

app = FastAPI(title="finnever-ml", version="0.1.0")

# Open CORS for local dev (the Next.js portal / API run on other localhost
# ports). Tighten to known origins before any non-dev deployment.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def root() -> dict[str, object]:
    return {"service": "finnever-ml", "ok": True}


@app.get("/health")
def health() -> dict[str, bool]:
    return {"ok": True}


@app.post("/score", response_model=LeadScore)
def score(features: LeadFeatures) -> LeadScore:
    """Score a captured lead (called by the API lead-triage consumer)."""
    return score_lead(features)


@app.post("/avm", response_model=AvmResponse)
def avm(req: AvmRequest) -> AvmResponse:
    """Return a rough valuation for pricing insight (decision support only)."""
    return estimate(req)
