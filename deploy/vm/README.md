# 팀 서버 VM 배포

팀 서버(`apps/server`, Java 26·Spring Boot)와 MySQL 8.4를 VM 한 대에 Docker Compose로 띄운다. 일반 데스크톱 사용자는 Docker를 설치하지 않는다. 데스크톱 앱이 이 서버 주소로 접속한다. 로컬 개발은 저장소 루트의 `compose.yaml`을 쓴다.

```
데스크톱 앱 ──HTTPS──▶ VM 플랫폼 주소(TLS 종료) ──▶ VM 웹 포트(기본 80) ──▶ server 컨테이너 :4000 ──▶ mysql 컨테이너 :3306
```

- MySQL은 호스트 포트를 열지 않는다. 데이터는 `cadora_mysql_data` 볼륨에 남는다.
- VM 플랫폼의 웹 포트 설정과 `.env`의 `CADORA_HTTP_PORT`가 같아야 한다.
- 같은 웹 포트를 쓰는 다른 컨테이너가 있으면 먼저 멈춘다.

## 필요한 것

- Linux VM과 Docker Engine, Docker Compose v2 이상, git, openssl, curl
- VM에서 GitHub, Docker Hub, Maven Central과 Gradle 배포 서버에 나갈 수 있어야 한다. 이미지를 VM에서 직접 빌드하기 때문이다.
- 메모리 4GB 정도. 첫 빌드는 2코어 기준 몇 분 걸린다.

## 처음 배포

```bash
git clone https://github.com/gymdong/SW_cadora.git ~/SW_cadora
cd ~/SW_cadora/deploy/vm
./deploy.sh --init   # 무작위 비밀값으로 .env 생성(권한 600, 값은 출력하지 않음)
# GitHub 로그인을 쓰려면 .env의 CADORA_AUTH_GITHUB_CLIENT_ID를 채운다(아래 참고)
./deploy.sh          # 이미지 빌드 → 컨테이너 시작 → GET /v1/me가 401이 될 때까지 확인
```

## 업데이트와 되돌리기

```bash
cd ~/SW_cadora && git pull
deploy/vm/deploy.sh             # 지금 커밋으로 다시 빌드. 직전 이미지는 cadora-server:previous로 남는다
deploy/vm/deploy.sh --rollback  # 직전 이미지로 되돌림(DB 마이그레이션은 되돌리지 않는다)
```

- 지금 돌고 있는 이미지의 커밋 확인: `docker image inspect cadora-server:latest --format '{{index .Config.Labels "org.opencontainers.image.revision"}}'`
- 로그: `cd ~/SW_cadora/deploy/vm && docker compose logs -f server`. 로그는 컨테이너마다 10MB × 3개까지 보관한다.
- 멈춤: `docker compose stop`. 데이터는 남는다. `docker compose down -v`는 DB 볼륨까지 지우므로 쓰지 않는다.

## 확인

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://<VM 웹 주소>/v1/me                 # 401: 인증 API 정상(404면 서명 키 미적용)
curl -s -X POST -H 'content-type: application/json' -d '{}' https://<VM 웹 주소>/v1/auth/github/device
# Client ID가 없으면 503 provider_unavailable, 있으면 200과 userCode
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: application/json' -d '{"displayName":"x"}' https://<VM 웹 주소>/v1/auth/dev-login
# 404: production에서 개발 로그인이 꺼져 있음
```

## 데스크톱 앱 연결

- 서버 주소는 끝에 `/v1`을 붙인다. 예: `https://<VM 웹 주소>/v1`
- 실행할 때 환경변수 `CADORA_SERVER_URL`로 넘기거나, 설치 파일을 빌드할 때 `CADORA_BUILD_SERVER_URL`로 넣는다.
- 앱은 https 주소만 받는다(이 PC의 localhost만 http 허용).

## GitHub 로그인(Client ID)

1. 팀이 관리할 GitHub 계정에서 Settings → Developer settings → OAuth Apps → New OAuth App을 연다.
2. Homepage URL과 Authorization callback URL에 VM 웹 주소를 넣는다. Device Flow는 callback을 쓰지 않는다.
3. 앱을 만든 뒤 **Enable Device Flow**를 켠다.
4. Client ID만 `.env`의 `CADORA_AUTH_GITHUB_CLIENT_ID`에 넣고 `docker compose up -d`로 반영한다.
5. 로그인을 켤 때 `.env`의 `CADORA_AUTH_ALLOWED_GITHUB_IDS`에 팀원 GitHub 숫자 ID(쉼표 구분)를 함께 넣는다. 비우면 GitHub 계정이 있는 누구나 로그인한다. 숫자 ID는 공개 정보이며 `gh api users/<로그인 이름> --jq .id`로 확인한다. 목록에서 뺀 계정은 다음 토큰 갱신(최대 15분) 때 로그인이 끊긴다.

Client secret은 만들거나 넣지 않는다. Device Flow는 secret 없이 동작한다.

## 보안

- `.env`는 git에 올리지 않고 권한 600으로 둔다. `cat .env`, `docker compose config`(값이 펼쳐짐), `docker inspect`(Env 포함)로 값을 화면·채팅에 노출하지 않는다. 설정 검사는 `docker compose config -q`로 한다.
- `SPRING_PROFILES_ACTIVE=production`이라 개발 로그인(`/v1/auth/dev-login`)은 404다.
- 서명 키를 바꾸면 발급된 액세스 토큰이 모두 무효가 된다. DB 비밀번호는 볼륨을 처음 만들 때만 적용된다.
- 남은 위험:
  - Java 26은 Temurin 일반 보안 업데이트가 끝났다.
  - 인증 없이 부를 수 있는 GitHub 기기 인증 시작 API에 요청 수 제한이 없다.
  - 실시간 동기화(WebSocket)는 아직 서버에 켜지 않았다.
