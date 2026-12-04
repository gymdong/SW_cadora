#!/usr/bin/env bash
# 팀 서버를 VM에서 빌드하고 띄운다. 자세한 내용은 README.md.
#   ./deploy.sh --init      처음 한 번: 무작위 비밀값으로 .env를 만든다(값은 출력하지 않는다)
#   ./deploy.sh             지금 체크아웃한 커밋으로 이미지를 만들고 컨테이너를 바꾼다
#   ./deploy.sh --rollback  직전에 쓰던 이미지로 되돌린다
set -euo pipefail
cd "$(dirname "$0")"

rnd() { openssl rand -base64 "$1" | tr -d '\n/+='; }

port() {
  local p
  p=$(sed -n 's/^CADORA_HTTP_PORT=//p' .env | tail -n1)
  echo "${p:-80}"
}

check_env() {
  [ -f .env ] || { echo ".env가 없어요. 먼저 ./deploy.sh --init 을 실행하세요."; exit 1; }
  local perm
  perm=$(stat -c %a .env)
  [ "$perm" = 600 ] || { echo ".env 권한이 $perm 이에요. chmod 600 .env 후 다시 실행하세요."; exit 1; }
}

# 인증 API가 살아 있으면 토큰 없는 GET /v1/me가 401이다(404면 서명 키가 적용되지 않은 것).
wait_ready() {
  local code=""
  for _ in $(seq 1 90); do
    code=$(curl -s -o /dev/null -m 3 -w '%{http_code}' "http://127.0.0.1:$(port)/v1/me" || true)
    if [ "$code" = 401 ]; then
      echo "서버 준비 완료: GET /v1/me → 401 (이미지 커밋 $(docker image inspect cadora-server:latest --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' | cut -c1-7))"
      return 0
    fi
    sleep 2
  done
  echo "서버가 3분 안에 준비되지 않았어요(마지막 응답: ${code:-없음}). docker compose logs server 로 확인하세요."
  return 1
}

case "${1:-}" in
  --init)
    if [ -e .env ]; then echo ".env가 이미 있어요. 덮어쓰지 않았어요."; exit 1; fi
    umask 077
    {
      echo "DB_PASSWORD=$(rnd 24)"
      echo "MYSQL_ROOT_PASSWORD=$(rnd 24)"
      echo "CADORA_AUTH_SIGNING_KEY=$(rnd 48)"
      echo "CADORA_AUTH_GITHUB_CLIENT_ID="
      echo "CADORA_AUTH_ALLOWED_GITHUB_IDS="
      echo "CADORA_HTTP_PORT=80"
    } > .env
    echo ".env를 만들었어요(권한 600, 값은 출력하지 않음). GitHub Client ID는 .env에 직접 넣으세요."
    ;;
  --rollback)
    check_env
    docker image inspect cadora-server:previous > /dev/null
    docker tag cadora-server:previous cadora-server:latest
    docker compose up -d --no-build server
    wait_ready
    ;;
  "")
    check_env
    CADORA_GIT_SHA="$(git -C ../.. rev-parse HEAD)"
    export CADORA_GIT_SHA
    if docker image inspect cadora-server:latest > /dev/null 2>&1; then
      docker tag cadora-server:latest cadora-server:previous
    fi
    docker compose build server
    docker compose up -d
    wait_ready
    ;;
  *)
    echo "사용법: $0 [--init | --rollback]"
    exit 2
    ;;
esac
