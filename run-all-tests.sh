#!/usr/bin/env bash
# Chạy toàn bộ kiểm thử của CareerLens – AI CV Analyzer và lưu kết quả vào test-results/
#   1) Unit test (node:test) + độ phủ code cho 3 service
#   2) E2E API test qua API Gateway (cần hệ thống đang chạy)
#   3) Postman collection bằng Newman
# Cách dùng:
#   docker compose up -d --build        # hoặc chạy 4 service thủ công
#   bash run-all-tests.sh               # BASE_URL mặc định http://localhost:8080
set -uo pipefail
cd "$(dirname "$0")"
BASE_URL="${BASE_URL:-http://localhost:8080}"
OUT=test-results
mkdir -p "$OUT"
REPORT="$OUT/test-report.txt"
STAMP="$(date '+%Y-%m-%d %H:%M:%S %Z')"
declare -A RESULT

line() { printf '%*s\n' 78 '' | tr ' ' '='; }

{
  line
  echo " CareerLens – AI CV Analyzer · BÁO CÁO KIỂM THỬ TỰ ĐỘNG"
  echo " Thời gian chạy : $STAMP"
  echo " Node.js        : $(node -v)    Gateway: $BASE_URL"
  line
} | tee "$REPORT"

# ---------- 1. Unit test ----------
for svc in api-gateway cv-service jd-service analysis-service insight-worker; do
  echo -e "\n>>> [UNIT] $svc : node --test --experimental-test-coverage" | tee -a "$REPORT"
  (cd "apps/$svc" && node --test --test-reporter=spec --experimental-test-coverage 2>&1) \
    | sed -E 's/\x1b\[[0-9;]*m//g' | tee "$OUT/unit-$svc.txt" | tee -a "$REPORT" >/dev/null
  pass=$(grep -E '^ℹ pass' "$OUT/unit-$svc.txt" | awk '{print $3}')
  fail=$(grep -E '^ℹ fail' "$OUT/unit-$svc.txt" | awk '{print $3}')
  RESULT["unit-$svc"]="$pass pass / $fail fail"
  grep -E '^(✔|✖)' "$OUT/unit-$svc.txt"
  echo "    → $svc: ${RESULT[unit-$svc]}"
done

# ---------- 2. E2E API ----------
echo -e "\n>>> [E2E] API Gateway $BASE_URL : node --test tests/e2e/api.e2e.test.js" | tee -a "$REPORT"
if curl -sf "$BASE_URL/health" >/dev/null; then
  BASE_URL="$BASE_URL" node --test --test-reporter=spec tests/e2e/api.e2e.test.js 2>&1 \
    | sed -E 's/\x1b\[[0-9;]*m//g' | tee "$OUT/e2e-api.txt" | tee -a "$REPORT" >/dev/null
  pass=$(grep -E '^ℹ pass' "$OUT/e2e-api.txt" | awk '{print $3}')
  fail=$(grep -E '^ℹ fail' "$OUT/e2e-api.txt" | awk '{print $3}')
  RESULT[e2e]="$pass pass / $fail fail"
  grep -E '^(✔|✖)' "$OUT/e2e-api.txt"
else
  RESULT[e2e]="SKIPPED (gateway không chạy)"
fi
echo "    → E2E: ${RESULT[e2e]}"

# ---------- 3. Postman / Newman ----------
echo -e "\n>>> [POSTMAN] newman run postman/AI-CV-Analyzer.postman_collection.json" | tee -a "$REPORT"
if curl -sf "$BASE_URL/health" >/dev/null; then
  npx --yes newman run postman/AI-CV-Analyzer.postman_collection.json --working-dir postman \
    --reporters cli --timeout-request 200000 --color off 2>&1 | tee "$OUT/postman-newman.txt" | tee -a "$REPORT" >/dev/null
  total=$(grep -E '│ +assertions' "$OUT/postman-newman.txt" | awk -F'│' '{gsub(/ /,"",$3); print $3}')
  failed=$(grep -E '│ +assertions' "$OUT/postman-newman.txt" | awk -F'│' '{gsub(/ /,"",$4); print $4}')
  RESULT[postman]="$((total - failed)) pass / $failed fail (assertions)"
  sed -n '/┌/,$p' "$OUT/postman-newman.txt"
else
  RESULT[postman]="SKIPPED (gateway không chạy)"
fi
echo "    → Postman: ${RESULT[postman]}"

# ---------- 4. UI (Playwright + Chrome, tùy chọn) ----------
echo -e "\n>>> [UI] python tests/e2e/ui.e2e.py $BASE_URL" | tee -a "$REPORT"
if curl -sf "$BASE_URL/health" >/dev/null && python3 -c 'import playwright' 2>/dev/null; then
  SHOT_DIR="$OUT" python3 tests/e2e/ui.e2e.py "$BASE_URL" 2>&1 | tee "$OUT/e2e-ui.txt" | tee -a "$REPORT" >/dev/null
  pass=$(grep -E '^ℹ pass' "$OUT/e2e-ui.txt" | awk '{print $3}')
  fail=$(grep -E '^ℹ fail' "$OUT/e2e-ui.txt" | awk '{print $3}')
  RESULT[ui]="$pass pass / $fail fail"
  grep -E '^(✔|✖)' "$OUT/e2e-ui.txt"
else
  RESULT[ui]="SKIPPED (cần: pip install playwright + Chrome)"
fi
echo "    → UI: ${RESULT[ui]}"

# ---------- 5. RabbitMQ: consumer idempotent + DLQ ----------
echo -e "\n>>> [RABBITMQ] docker compose exec -T insight-worker node src/demo.js" | tee -a "$REPORT"
if docker compose ps --status running -q insight-worker 2>/dev/null | grep -q .; then
  if docker compose exec -T insight-worker node src/demo.js 2>&1 | tee "$OUT/rabbitmq-demo.txt" | tee -a "$REPORT"; then RESULT[mq]="PASSED (idempotent + retry + DLQ)"; else RESULT[mq]="FAILED"; fi
else
  RESULT[mq]="SKIPPED (insight-worker không chạy)"
fi
echo "    → RabbitMQ: ${RESULT[mq]}"

# ---------- Tổng hợp ----------
{
  echo; line; echo " TỔNG HỢP"; line
  printf ' %-28s %s\n' "Unit - api-gateway"      "${RESULT[unit-api-gateway]}"
  printf ' %-28s %s\n' "Unit - cv-service"       "${RESULT[unit-cv-service]}"
  printf ' %-28s %s\n' "Unit - jd-service"       "${RESULT[unit-jd-service]}"
  printf ' %-28s %s\n' "Unit - analysis-service" "${RESULT[unit-analysis-service]}"
  printf ' %-28s %s\n' "Unit - insight-worker"   "${RESULT[unit-insight-worker]}"
  printf ' %-28s %s\n' "E2E API (Gateway)"       "${RESULT[e2e]}"
  printf ' %-28s %s\n' "Postman / Newman"        "${RESULT[postman]}"
  printf ' %-28s %s\n' "UI (Playwright)"         "${RESULT[ui]}"
  printf ' %-28s %s\n' "RabbitMQ (idempotent/DLQ)" "${RESULT[mq]}"
  line
} | tee -a "$REPORT"

if grep -qE '^✖|^not ok' "$OUT"/unit-*.txt "$OUT/e2e-api.txt" "$OUT/e2e-ui.txt" 2>/dev/null \
  || [[ "${RESULT[mq]}" == FAILED ]] \
  || [[ "${RESULT[postman]}" != SKIPPED* && "${RESULT[postman]}" != *"/ 0 fail"* ]]; then
  echo " KẾT LUẬN: CÓ TEST THẤT BẠI" | tee -a "$REPORT"; exit 1
fi
echo " KẾT LUẬN: TẤT CẢ TEST ĐỀU PASSED ✔" | tee -a "$REPORT"
