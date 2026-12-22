#!/usr/bin/env bash
# Điểm cộng: Xác thực JWT tại API Gateway.   bash scripts/jwt-demo.sh
set -u; cd "$(dirname "$0")/.."; source scripts/_lib.sh

step "1. Gọi API khi CHƯA có token → 401"
run "curl -s -w '\nHTTP %{http_code}\n' $GW/api/cvs"

step "2. Đăng nhập sai mật khẩu → 401"
run "curl -s -w '\nHTTP %{http_code}\n' -X POST $GW/auth/login -H 'Content-Type: application/json' -d '{\"username\":\"admin\",\"password\":\"sai-mat-khau\"}'"

step "3. Đăng nhập đúng → nhận JWT (HS256, hết hạn sau 1 giờ)"
run "curl -s -X POST $GW/auth/login -H 'Content-Type: application/json' -d '{\"username\":\"admin\",\"password\":\"admin123\"}' | jq '{tokenType, expiresAt, user, accessToken: (.accessToken[0:40] + \"...\")}'"
login

step "4. Giải mã phần payload của token (sub, role, iss, exp)"
run "echo \$TOKEN | cut -d. -f2 | tr '_-' '/+' | base64 -d 2>/dev/null | jq ."

step "5. Gọi API với header Authorization: Bearer <token> → 200"
run "curl -s -w 'HTTP %{http_code}\n' -o /dev/null -H \"$AUTH\" $GW/api/cvs"

step "6. Token bị sửa chữ ký → 401 INVALID_TOKEN"
run "curl -s -w '\nHTTP %{http_code}\n' -H \"Authorization: Bearer ${TOKEN%.*}.chu-ky-gia\" $GW/api/cvs"

step "7. Gateway gắn X-Request-Id và ghi log JSON cho từng request"
run "curl -s -D - -o /dev/null -H \"$AUTH\" -H 'X-Request-Id: demo-jwt-001' $GW/api/jds | grep -i -E 'x-request-id|x-ratelimit'"
run "docker compose logs --no-log-prefix api-gateway | grep demo-jwt-001 | tail -1"
