#!/usr/bin/env bash
# Điểm cộng: RabbitMQ cho luồng phụ, consumer idempotent, hàng đợi lỗi (DLQ).   bash scripts/rabbitmq-demo.sh
# Luồng: Analysis Service --analysis.completed--> exchange careerlens.events --> queue insight.analysis-completed
#        --> insight-worker (idempotent theo messageId) --lỗi--> retry (3 lần) --> insight.analysis-completed.dlq
# Giao diện quản trị RabbitMQ: http://localhost:15672  (careerlens / careerlens)
set -u; cd "$(dirname "$0")/.."; source scripts/_lib.sh
login; sample_data

step "1. Tạo một phân tích → Analysis Service ghi sự kiện vào outbox và publish lên RabbitMQ"
run "curl -s -o /tmp/an.json -w 'HTTP %{http_code}\n' -H \"$AUTH\" -X POST $GW/api/analyses -H 'Content-Type: application/json' -d '{\"cvId\":$CV_ID,\"jdId\":$JD_ID}'"
AN_ID=$(jq -r .id /tmp/an.json); sleep 2

step "2. insight-worker đã tiêu thụ sự kiện analysis.completed:$AN_ID"
run "curl -s -H \"$AUTH\" $GW/api/insights/messages/analysis.completed:$AN_ID | jq -c ."
run "curl -s -H \"$AUTH\" '$GW/api/insights/skill-demand?limit=5' | jq -c '.skills[] | {skill, missingCount}'"

step "3. Consumer idempotent + DLQ: gửi trùng 1 message và 1 message lỗi trực tiếp vào RabbitMQ"
run "docker compose exec -T insight-worker node src/demo.js"

step "4. Tổng hợp: số message đã xử lý, số bản trùng bị bỏ qua, độ sâu các hàng đợi"
run "curl -s -H \"$AUTH\" $GW/api/insights/summary | jq '{processedMessages, duplicatesSkipped, analysesCounted, queues}'"

step "5. Xem message trong DLQ (không xóa)"
run "curl -s -H \"$AUTH\" $GW/api/insights/dlq | jq '{queue, count, messages: [.messages[] | {messageId, retries, lastError, deathReason}]}'"

step "6. Log của worker: processed → retry 1..3 → dead-lettered, và bản trùng bị bỏ qua"
run "docker compose logs --no-log-prefix insight-worker | grep -E 'message_(processed|duplicate|retry|dead)' | tail -8"
