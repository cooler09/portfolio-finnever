# finnever-ml

The **data/ML surface** for Finnever. TypeScript (`apps/api`, `apps/web`) owns the
product surface; this Python/FastAPI service owns lead scoring, the AVM, and —
in time — ETL of events into ClickHouse.

It lives under `services/` on purpose: `services/` is **outside** the pnpm
workspace. This is a standalone Python project, not a pnpm package, so it is not
listed in `pnpm-workspace.yaml`.

## Where it fits

- **Lead scoring** — `POST /score`. The API's lead-triage consumer (Feature 05,
  `docs/features/05-*.md`) reacts to `lead.captured` events, calls this endpoint,
  and writes the returned score/band back to Postgres (`leads.score`,
  `leads.score_reason`). Today the model is a transparent rules-based heuristic;
  the TODO in `app/scoring.py` is to graduate it to a trained classifier or a
  Claude Haiku classification pass.
- **AVM** — `POST /avm`. A naive price-per-sqft comparables heuristic used for
  pricing **insight** around a listing (decision support only — see the Zillow
  Offers cautionary tale in `app/avm.py`).

Both scoring inputs are constrained to non-protected signals. See the FAIR
HOUSING note in `app/scoring.py`: never score on protected-class attributes or
proxies (e.g. ZIP as a race proxy, familial-status hints).

> scikit-learn is intentionally **not** a dependency yet, to keep installs
> light. Add it when the trained-model path lands.

## Configuration

Reads from the single monorepo-root `.env` (loaded via `python-dotenv`):

- `ML_PORT` (default `8000`) — port the service runs on.
- `DATABASE_URL` — Postgres connection (for future feature reads / ETL).
- `ANTHROPIC_API_KEY` — for the future Claude Haiku classification path.

## Run

```bash
cd services/ml
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

## Example requests

Score a lead:

```bash
curl -s http://localhost:8000/score \
  -H 'content-type: application/json' \
  -d '{
    "intent": "offer",
    "channel": "web",
    "has_phone": true,
    "message_len": 140,
    "listing_price_cents": 250000000,
    "days_on_market": 4
  }'
# -> {"score":100,"band":"hot","reason":"base 20; intent=offer +40; has phone +15; ..."}
```

Estimate a value (AVM):

```bash
curl -s http://localhost:8000/avm \
  -H 'content-type: application/json' \
  -d '{
    "property_type": "condo",
    "beds": 2,
    "baths": 2,
    "sqft": 1100,
    "neighborhood": "Tribeca",
    "lng": -74.0079,
    "lat": 40.7163
  }'
# -> {"estimate_cents":264000000,"low_cents":...,"high_cents":...,"confidence":0.85,"method":"ppsf-comps"}
```
