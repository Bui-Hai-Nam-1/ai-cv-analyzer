# Fault experiment results (after)

Run at 2026-12-14T15:20:41.031Z. Client gives up after 30s.

| Scenario | Step | HTTP | Time (ms) | error | analysis status | Note |
|---|---|---|---|---|---|---|
| 0. Baseline | POST /api/analyses #1 | 201 | 53 |  | COMPLETED |  |
| 0. Baseline | POST /api/analyses #2 | 201 | 18 |  | COMPLETED |  |
| 0. Baseline | POST /api/analyses #3 | 201 | 22 |  | COMPLETED |  |
| 1. JD Service stopped | POST /api/analyses | 503 | 192 | UPSTREAM_UNAVAILABLE | PENDING |  |
| 1. JD Service stopped | POST /api/analyses #2 | 503 | 163 | UPSTREAM_UNAVAILABLE | PENDING | circuit breaker opens after 3 failures |
| 1. JD Service stopped | POST /api/analyses #3 | 503 | 165 | UPSTREAM_UNAVAILABLE | PENDING | circuit breaker opens after 3 failures |
| 1. JD Service stopped | POST /api/analyses #4 | 503 | 8 | UPSTREAM_CIRCUIT_OPEN | PENDING | circuit breaker opens after 3 failures |
| 1. JD Service stopped | POST /api/analyses #5 | 503 | 7 | UPSTREAM_CIRCUIT_OPEN | PENDING | circuit breaker opens after 3 failures |
| 1. JD Service stopped | Analysis #6 after JD Service restarts | COMPLETED | 28122 |  | COMPLETED | background reconcile |
| 2. CV Service hangs (paused) | POST /api/analyses #1 | 504 | 5162 | UPSTREAM_TIMEOUT | PENDING |  |
| 2. CV Service hangs (paused) | POST /api/analyses #2 | 504 | 5163 | UPSTREAM_TIMEOUT | PENDING |  |
| 2. CV Service hangs (paused) | POST /api/analyses #3 | 504 | 5159 | UPSTREAM_TIMEOUT | PENDING |  |
| 2. CV Service hangs (paused) | POST /api/analyses #4 | 503 | 7 | UPSTREAM_CIRCUIT_OPEN | PENDING |  |
| 3. Analysis Service stopped | POST /api/analyses | 503 | 27 | UPSTREAM_UNAVAILABLE |  |  |
| 3. Analysis Service stopped | GET /api/cvs (other services keep working) | 200 | 5 |  |  |  |
