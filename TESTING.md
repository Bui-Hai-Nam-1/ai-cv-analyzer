# Hướng dẫn kiểm thử – CareerLens AI CV Analyzer

## Cấu trúc test
| Loại | Vị trí | Số test | Lệnh |
|---|---|---|---|
| Unit – CV Service | `apps/cv-service/test/*.test.js` | 12 | `cd apps/cv-service && npm test` |
| Unit – JD Service | `apps/jd-service/test/*.test.js` | 11 | `cd apps/jd-service && npm test` |
| Unit – Analysis Service | `apps/analysis-service/test/*.test.js` | 23 | `cd apps/analysis-service && npm test` |
| E2E API qua Gateway | `tests/e2e/api.e2e.test.js` | 34 | `node --test tests/e2e/api.e2e.test.js` |
| E2E giao diện (UI) | `tests/e2e/ui.e2e.py` | 11 | `python tests/e2e/ui.e2e.py` (cần `pip install playwright` + Chrome) |
| Postman / Newman | `postman/AI-CV-Analyzer.postman_collection.json` | 22 request / 26 assertion | `npx newman run ...` |

Test có tiền tố `[BUG-xxx]` là test hồi quy cho lỗi trong danh sách bug.

## 1. Cài dependency (chỉ lần đầu)
```bash
cd apps/cv-service && npm install && cd ../jd-service && npm install && cd ../analysis-service && npm install && cd ../api-gateway && npm install && cd ../..
```

## 2. Chỉ chạy unit test (không cần Docker)
```bash
cd apps/cv-service       && npm test && cd ../..
cd apps/jd-service       && npm test && cd ../..
cd apps/analysis-service && npm test && cd ../..
# kèm báo cáo độ phủ code:
cd apps/analysis-service && node --test --experimental-test-coverage && cd ../..
```

## 3. Chạy toàn bộ (unit + E2E + Postman), lưu kết quả vào `test-results/`
```bash
cp .env.example .env
docker compose up -d --build
# đợi các service sẵn sàng
curl http://localhost:8080/health
bash run-all-tests.sh
```
Trên Windows dùng **Git Bash** cho `run-all-tests.sh`, hoặc chạy từng lệnh trong PowerShell:
```powershell
cd apps\analysis-service; npm test; cd ..\..
node --test tests\e2e\api.e2e.test.js
npx --yes newman run postman\AI-CV-Analyzer.postman_collection.json --working-dir postman --reporters cli --timeout-request 200000
```

> Test `TC-RES-01/02/03` tự khởi động thêm một Analysis Service (cổng 3013, 3014) và một Gateway (cổng 8091) cục bộ
> để giả lập service phụ thuộc bị sập / chậm. Chúng cần kết nối tới `analysis_db` qua `localhost:5432`
> (mặc định trong docker-compose). Đặt `ANALYSIS_DATABASE_URL` nếu khác.

## Kết quả lần chạy gần nhất (11/12/2026)
- Unit: 46/46 pass · E2E API: 34/34 pass · Postman: 26/26 assertion pass · UI: 11/11 pass
- Độ phủ dòng: matching.js 99,3% · jd-processing.js / cv-processing.js xem `test-results/unit-*.txt`
