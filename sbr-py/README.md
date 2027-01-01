# sbr-py

Cloudflare Python Worker that uses the Sportsbook Review (SBR) GraphQL endpoint
through a pure-Python port of [mcranford86/PySBR](https://github.com/mcranford86/PySBR)
to obtain odds data and run modeling (edge).

- Runs on Cloudflare Workers with the `python_workers` flag. No Python packages needed.
- Uses the PySBR endpoint `https://ms.production-us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service`
  and the documented query shapes (events, current lines, sportsbooks).
- The PySBR client lives in `src/sbr_client.py` (pure Python, stdlib only).
- Reuses the sportsdataverse-py storage, odds, snapshot and enrichment helpers.

See the PySBR documentation and examples at https://pysbr.readthedocs.io/ and
https://github.com/mcranford86/PySBR for the full query reference.
