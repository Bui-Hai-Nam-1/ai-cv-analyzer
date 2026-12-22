# Fault experiment results (after)

Run at 2026-12-22T04:25:09.053Z. Client gives up after 60s.

| Scenario | Step | HTTP | Time (ms) | error | analysis status | Note |
|---|---|---|---|---|---|---|
| 0. Baseline | POST /api/analyses #1 | 201 | 101 |  | COMPLETED |  |
| 0. Baseline | POST /api/analyses #2 | 201 | 40 |  | COMPLETED |  |
| 0. Baseline | POST /api/analyses #3 | 201 | 23 |  | COMPLETED |  |
| 1. JD Service stopped | POST /api/analyses | 503 | 194 | UPSTREAM_UNAVAILABLE | FAILED |  |
| 1. JD Service stopped | POST /api/analyses #2 | 503 | 176 | UPSTREAM_UNAVAILABLE | FAILED | circuit breaker opens after 3 failures |
| 1. JD Service stopped | POST /api/analyses #3 | 503 | 170 | UPSTREAM_UNAVAILABLE | FAILED | circuit breaker opens after 3 failures |
| 1. JD Service stopped | POST /api/analyses #4 | 503 | 18 | UPSTREAM_CIRCUIT_OPEN | FAILED | circuit breaker opens after 3 failures |
| 1. JD Service stopped | POST /api/analyses #5 | 503 | 17 | UPSTREAM_CIRCUIT_OPEN | FAILED | circuit breaker opens after 3 failures |
| 1. JD Service stopped | Analysis #36 after JD Service restarts | FAILED | 7 |  | FAILED | background reconcile |
| 2. CV Service hangs (paused) | POST /api/analyses #1 | 504 | 5168 | UPSTREAM_TIMEOUT | FAILED |  |
| 2. CV Service hangs (paused) | POST /api/analyses #2 | 504 | 5164 | UPSTREAM_TIMEOUT | FAILED |  |
| 2. CV Service hangs (paused) | POST /api/analyses #3 | 504 | 5164 | UPSTREAM_TIMEOUT | FAILED |  |
| 2. CV Service hangs (paused) | POST /api/analyses #4 | 503 | 16 | UPSTREAM_CIRCUIT_OPEN | FAILED |  |
| 3. Analysis Service stopped | POST /api/analyses | 503 | 11 | UPSTREAM_UNAVAILABLE |  |  |
| 3. Analysis Service stopped | GET /api/cvs (other services keep working) | 200 | 8 |  |  |  |
