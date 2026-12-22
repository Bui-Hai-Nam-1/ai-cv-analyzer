#!/usr/bin/env bash
# Điểm cộng: Circuit Breaker (Analysis Service → CV/JD Service).   bash scripts/circuit-breaker-demo.sh
# Cấu hình: CB_FAILURE_THRESHOLD=3 lần lỗi liên tiếp → OPEN; sau CB_RESET_TIMEOUT_MS=10s → HALF_OPEN thử 1 request.
set -u; cd "$(dirname "$0")/.."; source scripts/_lib.sh
login; sample_data
breaker() { curl -s "$GW/health/services" | jq -c '.services["analysis-service"].circuitBreakers'; }

step "1. Bình thường: breaker CLOSED"
run "curl -s $GW/health/services | jq -c '.services[\"analysis-service\"].circuitBreakers'"

step "2. Tắt CV Service"
run "docker compose stop cv-service"

step "3. Gửi 5 yêu cầu phân tích liên tiếp: 3 lần đầu thử gọi CV Service (có retry), từ lần 4 breaker MỞ → trả lỗi ngay"
for i in 1 2 3 4 5; do
  run "curl -s -o /tmp/cb.json -w 'lần $i: HTTP %{http_code} trong %{time_total}s  ' -H \"$AUTH\" -X POST $GW/api/analyses -H 'Content-Type: application/json' -d '{\"cvId\":$CV_ID,\"jdId\":$JD_ID}'; jq -r .error /tmp/cb.json"
done

step "4. Trạng thái breaker: cv-service = OPEN"
run "curl -s $GW/health/services | jq -c '.services[\"analysis-service\"].circuitBreakers'"

step "5. Bật lại CV Service, chờ hết 10 s để breaker chuyển HALF_OPEN"
run "docker compose start cv-service"
run "sleep 11"

step "6. Request thử (HALF_OPEN) thành công → breaker đóng lại (CLOSED)"
run "curl -s -H \"$AUTH\" -X POST $GW/api/analyses -H 'Content-Type: application/json' -d '{\"cvId\":$CV_ID,\"jdId\":$JD_ID}' | jq -c '{id, status, matchScore: .result.matchScore}'"
run "curl -s $GW/health/services | jq -c '.services[\"analysis-service\"].circuitBreakers'"
