# Hướng dẫn demo các mục điểm cộng

Project đáp ứng đủ 4 mục điểm cộng, tổng **+1,25**. Mỗi mục có: file code để chỉ cho giảng viên, một lệnh demo trên terminal, và test tự động chứng minh.

| Mục | Điểm | Lệnh demo | File chính |
|---|---|---|---|
| RabbitMQ cho luồng phụ, consumer idempotent, DLQ | +0,5 | `bash scripts/rabbitmq-demo.sh` | `apps/insight-worker/src/consumer.js`, `topology.js`, `store.js`; `apps/analysis-service/src/events.js` |
| Xác thực JWT tại API Gateway | +0,25 | `bash scripts/jwt-demo.sh` | `apps/api-gateway/src/auth.js`, `apps/api-gateway/src/server.js` |
| Circuit Breaker | +0,25 | `bash scripts/circuit-breaker-demo.sh` | `apps/analysis-service/src/http-client.js`, `apps/analysis-service/src/server.js` |
| CI chạy test tự động | +0,25 | `git push` rồi mở tab **Actions** trên GitHub | `.github/workflows/ci.yml` |

## 0. Khởi động (một lệnh)

Chạy trong terminal **Git Bash** của VS Code, tại thư mục gốc project. Cần Docker Desktop đang mở, `curl` và `jq` (`winget install jqlang.jq`).

```bash
cp .env.example .env
docker compose up -d --build --wait
docker compose ps
```

Kết quả: 10 container chạy. Chỉ **Gateway (8080)** và **RabbitMQ (5672, 15672)** mở ra ngoài; CV/JD/Analysis/insight-worker chỉ nằm trong mạng Docker, nên không thể gọi vòng qua Gateway để né JWT.

Tài khoản đăng nhập web và API: `admin / admin123` (cấu hình bằng `AUTH_USERS` trong `.env`).

---

## 1. RabbitMQ + consumer idempotent + DLQ (+0,5)

**Luồng phụ:** sau khi một phân tích CV–JD hoàn tất, Analysis Service phát sự kiện `analysis.completed`. Service mới **insight-worker** nhận sự kiện và thống kê "kỹ năng thị trường đang thiếu nhiều nhất". Luồng chính (phân tích) không phụ thuộc luồng này: RabbitMQ sập thì phân tích vẫn chạy, sự kiện chờ trong outbox.

```
Analysis Service ──(transactional outbox)──► exchange careerlens.events ──analysis.completed──► queue insight.analysis-completed ──► insight-worker
                                                                                                   │ lỗi: retry tối đa 3 lần (queue .retry, TTL 1s)
                                                                                                   └► hết lượt: nack ─► careerlens.dlx ─► insight.analysis-completed.dlq
```

**Cách chứng minh từng ý:**

| Yêu cầu | Cơ chế | Chỉ vào code |
|---|---|---|
| Hàng đợi thông điệp | Exchange topic `careerlens.events`, queue bền `insight.analysis-completed` | `insight-worker/src/topology.js` |
| Không mất sự kiện | Ghi sự kiện vào bảng `analysis_outbox` **cùng transaction** với kết quả phân tích; vòng nền publish có publisher confirm | `analysis-service/src/events.js`, `server.js` (POST /analyses) |
| Consumer idempotent | `messageId` cố định `analysis.completed:<id>`; bảng `processed_messages` có khóa chính `message_id`; `INSERT … ON CONFLICT DO NOTHING` trong cùng transaction với việc cộng thống kê → message trùng bị bỏ qua, không cộng 2 lần | `insight-worker/src/store.js` (`recordOnce`), `consumer.js` |
| Retry | Lỗi → gửi sang `…retry` với header `x-retry-count + 1`; TTL 1 s rồi tự quay lại queue chính | `consumer.js`, `topology.js` |
| DLQ | Quá 3 lần → `nack(requeue=false)` → RabbitMQ dead-letter sang `insight.analysis-completed.dlq` qua `x-dead-letter-exchange` | `consumer.js`, `topology.js` |

**Lệnh demo:**

```bash
bash scripts/rabbitmq-demo.sh
```

Script sẽ: tạo phân tích → chứng minh worker đã nhận sự kiện → gửi **trùng** một message (chỉ xử lý 1 lần, `duplicates_skipped` tăng 1) → gửi **message lỗi** (thử lại 3 lần rồi vào DLQ) → in tổng hợp hàng đợi, nội dung DLQ và log của worker.

**Giao diện RabbitMQ để chụp ảnh:** mở http://localhost:15672 (đăng nhập `careerlens / careerlens`) → tab **Queues and Streams**: thấy 3 queue `insight.analysis-completed`, `.retry`, `.dlq` (DLQ có message). Bấm vào queue DLQ → **Get messages** để xem header `x-retry-count`, `x-last-error`, `x-death`.

**Lệnh lẻ hữu ích:**

```bash
docker compose exec -T insight-worker node src/demo.js        # chỉ phần idempotent + DLQ (có ✔/✖, dùng trong CI)
docker compose logs -f insight-worker                         # xem log processed / duplicate / retry / dead_lettered
cd apps/insight-worker && npm test && cd ../..                # 6 unit test của consumer
```

API (qua Gateway, cần token): `GET /api/insights/summary`, `GET /api/insights/skill-demand`, `GET /api/insights/dlq`, `GET /api/insights/messages/{messageId}`.

---

## 2. JWT tại API Gateway (+0,25)

| Ý | Cơ chế | Chỉ vào code |
|---|---|---|
| Cấp token | `POST /auth/login` kiểm tra tài khoản (so sánh an toàn `timingSafeEqual`), ký JWT **HS256**, có `sub`, `role`, `iss`, hạn 1 giờ | `api-gateway/src/auth.js` (`login`) |
| Chặn tại cổng | Middleware `requireAuth` gắn cho **mọi** `/api/*`; thiếu token → 401 `UNAUTHORIZED`, sai chữ ký → 401 `INVALID_TOKEN`, hết hạn → 401 `TOKEN_EXPIRED` | `auth.js` (`requireAuth`), `server.js` (`app.use('/api', auth.requireAuth)`) |
| Service phía sau không phải xử lý token | Gateway chuyển danh tính xuống bằng header `X-User-Id`, `X-User-Role` | `auth.js` |
| Giao diện web | Màn hình đăng nhập; token lưu trong cookie HttpOnly (chỉ khi web yêu cầu) | `public/index.html`, `public/app.js` |
| Chính sách gateway đi kèm | `X-Request-Id`, log JSON mỗi request, rate limit | `api-gateway/src/policies.js` |

**Lệnh demo:**

```bash
bash scripts/jwt-demo.sh
```

Script in lần lượt: gọi API không token (401) → đăng nhập sai (401) → đăng nhập đúng nhận token → giải mã payload → gọi API có token (200) → token giả chữ ký (401) → `X-Request-Id` và dòng log JSON của gateway.

Trên giao diện: mở http://localhost:8080 → màn hình **Đăng nhập CareerLens** hiện trước; đăng nhập xong mới thấy dữ liệu; góc trái dưới có tên người dùng và nút **Đăng xuất**.

Trên Postman: import `postman/AI-CV-Analyzer.postman_collection.json` → chạy **Login (JWT)** (token tự lưu vào biến `{{token}}`); các request `/api/*` gửi header `Authorization: Bearer {{token}}`; request **API without token (401)** chứng minh bị chặn.

Unit test: `cd apps/api-gateway && npm test` (9 test JWT + 3 test policy).

---

## 3. Circuit Breaker (+0,25)

| Ý | Cơ chế | Chỉ vào code |
|---|---|---|
| Ba trạng thái | **CLOSED** → lỗi 3 lần liên tiếp → **OPEN** (trả lỗi ngay, không gọi service) → sau 10 s → **HALF_OPEN** cho 1 request thử → thành công thì **CLOSED** | `analysis-service/src/http-client.js` (class `CircuitBreaker`) |
| Một breaker cho mỗi phụ thuộc | `cv-service` và `jd-service` có breaker riêng: CV sập không chặn lời gọi JD | `server.js` (`createHttpClient`, `getCv`, `getJd`) |
| Kết hợp timeout + retry | Timeout 2,5 s, retry 1 lần; lỗi 4xx (nghiệp vụ) không tính là lỗi hạ tầng, không mở breaker | `http-client.js` |
| Quan sát được | `GET /health/services` hiện trạng thái breaker; lỗi trả mã `UPSTREAM_CIRCUIT_OPEN` | `server.js` (`/health`), `api-gateway/src/server.js` |
| Cấu hình | `CB_FAILURE_THRESHOLD=3`, `CB_RESET_TIMEOUT_MS=10000` trong `.env` | `docker-compose.yml` |

**Lệnh demo:**

```bash
bash scripts/circuit-breaker-demo.sh
```

Kết quả mong đợi: 3 lần đầu `UPSTREAM_UNAVAILABLE` (~0,17–0,2 s, có thử gọi CV Service); lần 4 và 5 `UPSTREAM_CIRCUIT_OPEN` trong ~0,015 s (không gọi nữa); `/health/services` báo `cv-service: OPEN`; bật lại CV Service, chờ 10 s, request thử thành công và breaker về `CLOSED`.

Thí nghiệm đầy đủ (có số liệu trước/sau, ghi ra `docs/fault-results-after.md`): `node scripts/fault-test.js after`.

---

## 4. CI chạy test tự động (+0,25)

File `.github/workflows/ci.yml` chạy trên GitHub Actions mỗi lần `push` hoặc tạo Pull Request:

1. **Unit tests** (5 job song song): api-gateway, cv-service, jd-service, analysis-service, insight-worker.
2. **Integration tests** (chỉ chạy khi unit xanh): `docker compose up -d --build --wait` → E2E API (42 test: JWT, luồng CV/JD/phân tích, circuit breaker, RabbitMQ) → Postman/Newman → kiểm tra RabbitMQ idempotent + DLQ → thí nghiệm lỗi `fault-test.js` → tải kết quả lên làm artifact → in log service nếu có lỗi.

**Cách show:**

```bash
git add .
git commit -m "feat: JWT, circuit breaker, RabbitMQ side flow with DLQ, CI"
git push
```

Mở repository trên GitHub → tab **Actions** → workflow **CI** → chụp màn hình các job màu xanh; bấm vào job **Integration tests** để thấy từng bước và log test; mục **Artifacts** có file `fault-results`.

Có thể chạy lại thủ công: tab **Actions** → **CI** → **Run workflow**.

Chạy cùng các bước đó trên máy mình:

```bash
bash run-all-tests.sh        # unit 5 service + E2E + Postman + UI + RabbitMQ, kết quả trong test-results/
```

---

## Ghi chú

- `docker-compose.debug.yml` mở lại cổng 3001–3004 khi cần gỡ lỗi: `docker compose -f docker-compose.yml -f docker-compose.debug.yml up -d`.
- Hai test E2E `TC-RES-01/02` và `TC-CB-01` tự khởi động thêm một Analysis Service trên máy và cần kết nối thẳng vào `analysis-db`. Trên Windows/Docker Desktop, IP container thường không truy cập được từ máy host; khi đó tạm mở cổng DB hoặc tin vào kết quả trên CI (Linux).
- Đổi `JWT_SECRET` khi triển khai thật; mặc định chỉ dành cho môi trường dev.
