# Shared helpers for the demo scripts (source it). Needs: curl, jq.
GW="${GATEWAY_URL:-http://localhost:8080}"
TOKEN=""
step() { printf '\n\033[1;33m# %s\033[0m\n' "$*"; }
# Prints the command (the JWT is shown as $TOKEN), then runs it.
run()  { local shown="$*"; [ -n "$TOKEN" ] && shown="${shown//$TOKEN/\$TOKEN}"; printf '\033[1;32m$\033[0m %s\n' "$shown"; eval "$@"; }
login() {
  TOKEN=$(curl -s -X POST "$GW/auth/login" -H 'Content-Type: application/json' \
    -d "{\"username\":\"${AUTH_USER:-admin}\",\"password\":\"${AUTH_PASSWORD:-admin123}\"}" | jq -r .accessToken)
  AUTH="Authorization: Bearer $TOKEN"
  [ -n "$TOKEN" ] && [ "$TOKEN" != null ] || { echo "Đăng nhập thất bại – hệ thống đã chạy chưa? (docker compose up -d)"; exit 1; }
}
sample_data() {
  CV_ID=$(curl -s -H "$AUTH" -F file=@postman/fixtures/sample-cv.docx -F name="Nguyen Van A" "$GW/api/cvs" | jq -r .id)
  JD_ID=$(curl -s -H "$AUTH" -F file=@postman/fixtures/sample-jd.txt -F title="Backend Developer" "$GW/api/jds" | jq -r .id)
  echo "Dữ liệu mẫu: CV #$CV_ID, JD #$JD_ID"
}
