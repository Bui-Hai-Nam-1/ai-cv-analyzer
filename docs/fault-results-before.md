# Fault experiment results (before)

Run at 2026-12-14T15:24:07.872Z. Client gives up after 30s.

| Scenario | Step | HTTP | Time (ms) | error | analysis status | Note |
|---|---|---|---|---|---|---|
| 0. Baseline | POST /api/analyses #1 | 201 | 61 |  | COMPLETED |  |
| 0. Baseline | POST /api/analyses #2 | 201 | 18 |  | COMPLETED |  |
| 0. Baseline | POST /api/analyses #3 | 201 | 22 |  | COMPLETED |  |
| 1. JD Service stopped | POST /api/analyses | 503 | 36 | UPSTREAM_UNAVAILABLE | PENDING |  |
| 1. JD Service stopped | POST /api/analyses #2 | 503 | 15 | UPSTREAM_UNAVAILABLE | PENDING |  |
| 1. JD Service stopped | POST /api/analyses #3 | 503 | 10 | UPSTREAM_UNAVAILABLE | PENDING |  |
| 1. JD Service stopped | POST /api/analyses #4 | 503 | 8 | UPSTREAM_UNAVAILABLE | PENDING |  |
| 1. JD Service stopped | POST /api/analyses #5 | 503 | 8 | UPSTREAM_UNAVAILABLE | PENDING |  |
| 1. JD Service stopped | Analysis #18 after JD Service restarts | PENDING | > 75000 (stuck) |  | PENDING | no reconcile |
| 2. CV Service hangs (paused) | POST /api/analyses #1 | hang>30s | 30002 |  |  |  |
| 2. CV Service hangs (paused) | POST /api/analyses #2 | hang>30s | 30001 |  |  |  |
| 2. CV Service hangs (paused) | POST /api/analyses #3 | hang>30s | 30001 |  |  |  |
| 2. CV Service hangs (paused) | POST /api/analyses #4 | hang>30s | 30001 |  |  |  |
| 3. Analysis Service stopped | POST /api/analyses | 503 | 27 | UPSTREAM_UNAVAILABLE |  |  |
| 3. Analysis Service stopped | GET /api/cvs (other services keep working) | 200 | 5 |  |  |  |
