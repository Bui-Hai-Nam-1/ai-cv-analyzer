#!/usr/bin/env bash
# Kịch bản kiểm thử sự cố (Hình 6.2 / 6.3). Cần: docker compose up -d, curl, jq.
#   bash scripts/fault-demo.sh cv-service   # Hình 6.2 – CV Service không hoạt động
#   bash scripts/fault-demo.sh jd-service   # Hình 6.3 – JD Service gặp sự cố
set -u
SVC="${1:-cv-service}"
GW="${GATEWAY_URL:-http://localhost:8080}"
cd "$(dirname "$0")/.."
step() { printf '\n\033[1;33m# %s\033[0m\n' "$*"; }
TOKEN=""
# Prints the command (with the JWT shown as $TOKEN), then runs it.
run()  { local shown="$*"; [ -n "$TOKEN" ] && shown="${shown//$TOKEN/\$TOKEN}"; printf '\033[1;32m$\033[0m %s\n' "$shown"; eval "$@"; }

step "Đăng nhập lấy JWT (mọi /api/* đều cần token)"
TOKEN=$(curl -s -X POST "$GW/auth/login" -H 'Content-Type: application/json' -d "{\"username\":\"${AUTH_USER:-admin}\",\"password\":\"${AUTH_PASSWORD:-admin123}\"}" | jq -r .accessToken)
AUTH="Authorization: Bearer $TOKEN"
echo "token: ${TOKEN:0:24}..."

step "Chuẩn bị dữ liệu: CV và JD mẫu"
CV_ID=$(curl -s -H "$AUTH" -F file=@postman/fixtures/sample-cv.docx -F name="Nguyen Van A" "$GW/api/cvs" | jq -r .id)
JD_ID=$(curl -s -H "$AUTH" -F file=@postman/fixtures/sample-jd.txt -F title="Backend Developer" "$GW/api/jds" | jq -r .id)
echo "CV #$CV_ID, JD #$JD_ID"

step "Bước 1: Dừng $SVC"
run docker compose stop "$SVC"
run "docker compose ps -a $SVC --format 'table {{.Service}}\t{{.Status}}'"

step "Bước 2: Health check qua Gateway phát hiện $SVC ngừng hoạt động"
run "curl -s -o /dev/null -w 'HTTP %{http_code}\n' $GW/health/services"
run "curl -s $GW/health/services | jq -c '{status, cv: .services[\"cv-service\"].status, jd: .services[\"jd-service\"].status, analysis: .services[\"analysis-service\"].status}'"

step "Bước 3: Gọi API của $SVC qua Gateway"
if [ "$SVC" = cv-service ]; then run "curl -s -H \"$AUTH\" -w '\nHTTP %{http_code}\n' $GW/api/cvs/$CV_ID"; else run "curl -s -H \"$AUTH\" -w '\nHTTP %{http_code}\n' $GW/api/jds/$JD_ID"; fi

step "Bước 4: Yêu cầu phân tích CV #$CV_ID với JD #$JD_ID"
run "curl -s -H \"$AUTH\" -w '\nHTTP %{http_code}\n' -X POST $GW/api/analyses -H 'Content-Type: application/json' -d '{\"cvId\":$CV_ID,\"jdId\":$JD_ID}'"

step "Bước 5: Bản ghi phân tích mới nhất ở trạng thái FAILED (không treo PENDING)"
run "curl -s -H \"$AUTH\" $GW/api/analyses | jq -c '.[0] | {id, cv_id, jd_id, status, error}'"

step "Bước 6: Khởi động lại $SVC, hệ thống phục hồi"
run "docker compose start $SVC && sleep 4"
run "curl -s $GW/health/services | jq -c '{status, svc: .services[\"$SVC\"].status}'"
run "curl -s -H \"$AUTH\" -X POST $GW/api/analyses -H 'Content-Type: application/json' -d '{\"cvId\":$CV_ID,\"jdId\":$JD_ID}' | jq -c '{id, status, matchScore: .result.matchScore}'"
