# Measurement boundaries

## Study server: measured GPU energy (v5.4)
On a computer with an NVIDIA GPU, every coach request is metered:

1. **Sampling.** `nvidia-smi` reports board power for all GPUs every 100 ms while the request runs; energy = Σ P × Δt, in Wh.
2. **Idle baseline.** At start-up the server averages GPU power for 10 s while idle (`--baseline-seconds`; re-measure in Ledger → Calibrate). Each request is charged only the energy above idle: E_net = E_gross − P_idle × t. Both values are stored.
3. **Boundary.** GPU boards only. CPU, memory, fans, storage and power-supply losses are excluded. To report whole-computer energy, measure the same request set with a wall-plug meter and report the ratio.
4. **Basis.** These records are labelled **measured**. Code runs remain CPU events (RAPL if readable, otherwise authored).
5. **Model state.** The model is kept loaded (`keep_alive` 60 min) and warmed up at start-up, so requests do not include model loading; `load_duration` is recorded for every request to verify this.
6. **Tokens and timings.** Ollama's prompt and output token counts and its load, prompt-processing and generation durations are stored with each request, with the model name and digest. Ollama may reuse a cached prompt prefix (e.g. in follow-ups); then `prompt_eval_count` counts only the newly processed tokens.

## Calibrating the pre-request estimates
With the study server running, `python tools/calibrate.py --rounds 3` sends a fixed set of requests (every coach mission × Nudge/Point/Explain, error explanations, three solutions), fits E = a × prompt tokens + b × output tokens to the measured energies, and writes `content/measured_profile.json` (plus a CSV of every request). The range shown before asking = the fitted coefficients × the 10th–90th percentile of measured/fitted ratios. Restart the server to use it; the coach then says the estimates come from measurements on this server.

Water for measured requests = measured energy × the grid water intensity set in Calibrate. Set a sourced value for your region (consumption basis) before the study; otherwise the authored 1–3 L/kWh range is used and labelled.


## Energy (per event: one Run, or one hint request)
| Basis | When | Equation | Boundary |
|---|---|---|---|
| measured | Linux RAPL package counters readable | E_Wh = Σ Δ energy_uJ / 3.6e9 (wraparound via `max_energy_range_uj`; top-level packages only) | CPU package; includes concurrent work; excludes GPU, display, other components |
| estimated | Researcher entered an average power | E_Wh = P_W × t_s / 3600 | Whatever the power measurement covered (stated in `source`) |
| authored | No measurement or calibration; teaching profile on (default) | E_Wh ∈ [P_lo, P_hi] × t_s / 3600 with declared ranges (runs 10–35 W, local LLM 20–90 W) | Teaching assumption, labelled AUTHORED; never presented as measured |
| unknown | None of the above, or authored hints (text lookup) | `null` | — |

`t_s` is host wall time of the event: interpreter start-up, all checks, and teardown for runs; request through completed response for hints. Very short events are noisy; credible comparisons need repeated batches and a baseline.

Most modern Linux systems restrict RAPL to root (CVE-2020-8694 mitigation), so *measured* is uncommon in classrooms. `/api/status` reports why.

## Coach requests: two assistant options
Students choose a **small model on this computer** or a **large cloud model (simulated)**. Estimates before a request, and records for any request that is not a metered local call, use authored per-token ranges:

| Profile | Wh per output token | Wh per prompt token | Water |
|---|---|---|---|
| Small, this computer | 0.00014–0.0025 (20–90 W at 10–40 tokens/s) | 0.00001–0.0002 | grid 1–3 L/kWh × E |
| Large, cloud (simulated) | 0.0003–0.005 | 0.00003–0.0005 | WUE 0.2–1.8 L/kWh × E + grid 1–3 L/kWh × PUE 1.1–1.4 × E |

A typical cloud hint (~500 prompt + ~100 output tokens) is about 0.05–0.75 Wh. This brackets published per-prompt figures for large production models: Google reported a median Gemini Apps text prompt of 0.24 Wh and 0.26 mL of water ([Google Cloud, Aug 2025](https://cloud.google.com/blog/products/infrastructure/measuring-the-environmental-impact-of-ai-inference)); Epoch AI estimated about 0.3 Wh for a typical ChatGPT query ([Epoch AI, Feb 2025](https://epoch.ai/gradient-updates/how-much-energy-does-chatgpt-use)). The two profiles overlap: a small local model is not automatically cheaper per request, while the cloud option adds site cooling water. These are teaching ranges, not measurements of any product.

A real local model call is metered as in the table above (wall time × power), with its token counts attached. A "large cloud" request is always a scenario record, even when the text is generated locally (by `largeModel` if configured, else the default model).

## Water
Electricity-related only, for this local boundary:

W_mL = E_Wh × I_grid (L/kWh)   — units: (Wh/1000) × (L/kWh) × 1000 mL/L = mL

I_grid comes from the researcher's sourced value (consumption basis, region, year) or the authored range 1.0–3.0 L/kWh. Direct data-center cooling is outside this boundary and is recorded as `null`, not zero.

For remote services (used only in authored challenges): E_facility = PUE × E_IT; W_site = WUE_site × E_IT; W_elec = I_grid × E_facility. WUE_site must use the IT-energy denominator; do not double count upstream water.

## Sessions
Totals are known subtotals (interval sums) with a separate count of unknown events. Calibration changes affect future events only; every event stores its inputs.

## Sources
CodeCarbon power-estimation documentation; U.S. DOE *Best Practices Guide for Energy-Efficient Data Center Design* (2024); Macknick et al. (2012) for electricity water factors; Mytton (2021) and Li et al. (2025) for data-center water.
