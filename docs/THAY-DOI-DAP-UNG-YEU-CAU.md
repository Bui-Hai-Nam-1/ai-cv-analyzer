# Các thay đổi để đáp ứng yêu cầu bài tập lớn

Tài liệu này ghi lại từng thay đổi, gắn với yêu cầu tương ứng trong đề bài, để nhóm dùng khi viết báo cáo và trả lời vấn đáp.

## Cách chạy

```bash
docker compose up -d --build        # chạy toàn hệ thống bằng một lệnh
# Mở http://localhost:8080 (cổng duy nhất được mở ra ngoài)

npx --yes newman run postman/AI-CV-Analyzer.postman_collection.json --working-dir postman --reporters cli --timeout-request 60000

node scripts/fault-test.js before   # số liệu "trước": tắt timeout/retry/breaker/reconcile
node scripts/fault-test.js after    # số liệu "sau": cấu hình mặc định
```

Muốn gọi trực tiếp từng service khi debug thì dùng: `docker compose -f docker-compose.yml -f docker-compose.debug.yml up -d`.

## Bảng đối chiếu thay đổi

| YC | Vấn đề trước đây | Thay đổi | File |
|---|---|---|---|
| 3 | Gateway OpenAPI thiếu `reanalyze`; Analysis OpenAPI thiếu 409/422 | Bổ sung endpoint `POST /analyses/{id}/retry`, mô tả đủ mã lỗi | `apps/*/openapi.yaml` |
| 4 | Gateway gần như chỉ proxy; cổng 3001–3003 mở ra host nên gateway không phải điểm vào duy nhất | Thêm chính sách: `X-Request-Id`, log truy cập dạng JSON, rate limit theo IP (429), giới hạn kích thước request (413), `GET /health/services`, 404 cho route lạ. Bỏ `ports` của 3 service (dùng `expose`) | `apps/api-gateway/src/policies.js`, `server.js`, `docker-compose.yml`, `docker-compose.debug.yml` |
| 5 | Upstream trả 4xx khác 404 vẫn bị báo `UPSTREAM_UNAVAILABLE` | Tách module `http-client.js` (timeout 2,5 s, retry 1 lần, backoff 150 ms, **circuit breaker**). Ánh xạ lỗi tập trung trong `describeError` | `apps/analysis-service/src/http-client.js`, `server.js` |
| 6 | Bản ghi PENDING không bao giờ được xử lý lại | Job đối soát chạy mỗi 30 s, thử lại PENDING tối đa 5 lần rồi chuyển FAILED. Thêm `POST /analyses/{id}/retry` (409 nếu đã COMPLETED). Có cột `attempts` | `apps/analysis-service/src/server.js` |
| 7 | `cv-service` dùng `npm ci` mà không có `package-lock.json` nên có thể build hỏng | Đổi sang `npm install`. Thêm healthcheck cho 3 service; gateway chỉ khởi động khi các service đã healthy | `apps/cv-service/Dockerfile`, `docker-compose.yml` |
| 8 | Chỉ có 2 ca lỗi (đều là 400 do dữ liệu đầu vào); chưa có số liệu thử lỗi | Postman tăng lên 26 request: thêm 404, 409, ca lỗi nghiệp vụ đi qua nhiều service. Script thử lỗi tự sinh bảng số liệu trước/sau | `postman/…collection.json`, `scripts/fault-test.js`, `docs/fault-results-*.md` |
| Điểm cộng | Chưa có | RabbitMQ cho luồng phụ `analysis.completed` với consumer idempotent + retry + DLQ (+0,5); JWT tại API Gateway (+0,25); Circuit Breaker (+0,25); CI GitHub Actions chạy unit test, E2E, Newman, kiểm tra RabbitMQ và thử lỗi (+0,25). Cách demo: `docs/HUONG-DAN-DIEM-CONG.md` | `apps/insight-worker/`, `apps/analysis-service/src/events.js`, `apps/api-gateway/src/auth.js`, `http-client.js`, `.github/workflows/ci.yml` |

## Quy tắc nghiệp vụ (đưa vào báo cáo, mục Nghiệp vụ)

1. CV chỉ nhận file PDF/DOCX ≤ 10 MB, nội dung trích xuất được ≥ 20 ký tự và ≤ 100.000 ký tự (400/413/415/422).
2. JD phải có tiêu đề và nội dung ≥ 20 ký tự; file chỉ nhận TXT/PDF/DOCX (400/415).
3. Muốn phân tích thì phải có CV và JD tồn tại. Nếu thiếu, phân tích bị lưu FAILED và trả 404 `RELATED_RESOURCE_NOT_FOUND`.
4. Chỉ xem được khoảng trống kỹ năng và đề xuất khi phân tích đã COMPLETED; nếu chưa thì trả 409 `ANALYSIS_NOT_COMPLETED`.
5. Không chạy lại một phân tích đã COMPLETED (409 `ANALYSIS_ALREADY_COMPLETED`); không xử lý song song cùng một phân tích (409 `ANALYSIS_IN_PROGRESS`).
6. Một yêu cầu được tính là đạt khi độ phủ ≥ 50%. Yêu cầu must-have có trọng số gấp đôi nice-to-have; nếu nhận diện được vai trò FE/BE thì độ khớp vai trò chiếm 20% điểm tổng.
7. Chỉ tạo thêm đề xuất khi còn yêu cầu chưa đạt 100% và còn hướng đề xuất mới (409 `NO_SKILL_GAPS`, `NO_MORE_UNIQUE_RECOMMENDATIONS`).

## Luồng nhiều bước (YC 6) – cách giải thích khi vấn đáp

`POST /api/analyses`: Gateway → Analysis Service. Analysis Service tạo bản ghi **PENDING**, sau đó (1) đọc CV từ CV Service, (2) đọc JD từ JD Service, (3) tính điểm và tạo đề xuất, (4) lưu **COMPLETED**.

- Lỗi nghiệp vụ (CV/JD trả 4xx) hoặc AI lỗi: kết quả đã rõ, lưu **FAILED**.
- Lỗi hạ tầng (503/504/circuit mở): chưa biết kết quả, giữ **PENDING**. Job đối soát sẽ tự chạy lại; sau 5 lần vẫn lỗi thì chuyển **FAILED**.
- Không cần hoàn tác vì bước (1) và (2) chỉ đọc dữ liệu, không làm thay đổi trạng thái của service khác. Đây là lý do nhóm chọn cách dùng trạng thái PENDING thay vì compensation.

## Số liệu thử lỗi (đo trên máy kiểm tra, mỗi máy sẽ ra số khác)

| Tình huống | Trước (không timeout/retry/breaker/reconcile) | Sau |
|---|---|---|
| JD Service tắt | 503 sau 8–36 ms. Bản ghi **kẹt PENDING vĩnh viễn** dù JD Service đã bật lại | 503 sau ~165–190 ms (đã thử lại 1 lần). Từ lần gọi thứ 4, circuit mở nên trả lỗi nhanh còn ~7 ms (`UPSTREAM_CIRCUIT_OPEN`). Bản ghi PENDING **tự chuyển COMPLETED khoảng 28 s** sau khi JD Service bật lại |
| CV Service treo (`docker compose pause`) | Request **treo**: client bỏ cuộc sau 30 s, gateway chỉ cắt ở 190 s | 504 `UPSTREAM_TIMEOUT` sau **~5,16 s** (2 × 2,5 s + 150 ms backoff). Sau 3 lần, circuit mở nên trả lỗi trong 7 ms |
| Analysis Service tắt | Gateway trả 503 sau 27 ms; CV/JD vẫn hoạt động (200, 5 ms) | Giống cột trước: các service độc lập với nhau |

Chi tiết từng lần gọi: `docs/fault-results-before.md`, `docs/fault-results-after.md`. Nên chạy lại script trên máy của nhóm và dùng số liệu của chính nhóm trong báo cáo.

## Còn lại nhóm phải tự làm

- Báo cáo PDF ≥ 30 trang (sơ đồ kiến trúc 1 trang; bảng service – dữ liệu – trách nhiệm; lý do chia service; khai báo đã dùng công cụ AI).
- Slide ≤ 10 trang.
- Nếu nhóm có **5 người**: cần thêm service nghiệp vụ thứ 4 (ví dụ Notification hoặc User/Auth service).
- Điểm cộng: đã làm đủ 4 mục (+1,25). Lệnh demo và file cần chỉ cho giảng viên: `docs/HUONG-DAN-DIEM-CONG.md`.
