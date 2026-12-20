<p align="center">
  <img src="docs/images/logo.svg" width="88" alt="Cadora 로고">
</p>

<h1 align="center">Cadora</h1>

<p align="center">
  <b>AI 시대 팀플을 위한 프로젝트 워크스페이스</b><br>
  프로젝트마다 독립된 작업 환경을 만들고, 팀원들의 AI 작업을 한 화면에서 조율합니다.
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.7.0-2850C8">
  <img alt="platform" src="https://img.shields.io/badge/platform-Windows%2011%20%C2%B7%20macOS-14213D">
  <img alt="desktop" src="https://img.shields.io/badge/desktop-Electron%20%C2%B7%20TypeScript-3A4566">
  <img alt="server" src="https://img.shields.io/badge/server-Spring%20Boot%20%C2%B7%20MySQL-3A4566">
</p>

<p align="center">
  <img src="docs/images/team-live.jpg" alt="팀원 4명의 AI 에이전트가 각각 어떤 작업을 하는지 보여 주는 팀 실시간 현황 화면" width="860">
</p>

## 소개

과제와 팀 프로젝트를 한 컴퓨터에서 동시에 진행하면 브라우저 로그인, 다운로드 파일, 서버 포트, 환경변수가 서로 섞입니다. 팀원마다 AI 코딩 에이전트를 쓰면 같은 기능을 두 번 만들거나, 누군가의 에이전트가 DB 스키마를 바꾼 사실을 머지한 뒤에야 알게 됩니다.

Cadora는 이 두 문제를 하나의 데스크톱 앱에서 다룹니다.

| | 기능 | 설명 |
|---|---|---|
| 1 | **워크스페이스 격리** | 프로젝트마다 브라우저 세션, 다운로드 폴더, 터미널, 환경변수를 따로 둡니다. 여러 워크스페이스를 동시에 켜 둘 수 있습니다. |
| 2 | **팀 환경 배포** | 팀장이 저장소·고정 탭·실행 스크립트·AI 규칙을 한 번 설정하면, 팀원은 초대 코드 하나로 같은 환경에서 시작합니다. |
| 3 | **팀 AI 작업 조율** | 팀원별 AI 에이전트의 작업 현황을 실시간으로 보고, 공유 자원 충돌 가능성을 머지 전에 경고합니다. |

Cadora는 에디터나 AI 모델을 새로 만들지 않습니다. VS Code, Claude Code, Discord처럼 이미 쓰는 도구를 연결하고, 그 위에서 작업 환경과 팀 상황을 관리하는 계층입니다.

## 주요 화면

### 워크스페이스 격리
워크스페이스마다 전용 브라우저 세션(`persist:ws_*`)과 터미널이 붙습니다. 한 워크스페이스에서 로그인하거나 받은 파일은 다른 워크스페이스에 섞이지 않습니다.

<p align="center"><img src="docs/images/workspace-isolation.jpg" alt="'알고리즘 과제' 워크스페이스. 전용 브라우저 세션과 터미널이 함께 열려 있다" width="760"></p>

### 팀 합류와 동시 작업
초대 코드로 합류한 팀원은 같은 팀 설정을 받습니다. 각자 작업 제목을 붙여 Claude Code를 실행하면, 에이전트 실행과 상태 감지는 [Herdr](https://herdr.dev)가 맡아 앱을 닫아도 작업이 이어집니다.

<p align="center">
  <img src="docs/images/team-join.jpg" alt="팀원 4명의 화면에 같은 팀 워크스페이스가 열린 장면" width="49%">
  <img src="docs/images/agents-running.jpg" alt="팀원 4명이 각자 Claude Code를 실행 중인 장면" width="49%">
</p>

### 충돌 경고와 에이전트 전달
다른 팀원의 에이전트가 같은 공유 자원(예: `prisma/schema.prisma`)을 바꾸면 근거와 함께 경고가 옵니다. 경고 내용은 버튼 하나로 내 에이전트의 입력창에 넣을 수 있습니다. 작업을 막지 않고 알리기만 합니다.

<p align="center">
  <img src="docs/images/conflict-alert.jpg" alt="'DB 스키마 충돌 가능' 경고와 근거" width="49%">
  <img src="docs/images/notify-agent.jpg" alt="'내 에이전트에게 알려주기' 창" width="49%">
</p>

### 팀과 공유하는 정보

| 공유함 | 공유하지 않음 |
|---|---|
| 작업 제목(끌 수 있음), 에이전트 상태, 브랜치, 바뀐 파일 경로, 경고 | 코드 본문, 프롬프트 원문, 로그인 쿠키·토큰, 환경변수 값, 내 PC의 폴더 경로 |

민감한 값은 앱에서 보내기 전에 한 번, 서버에서 받을 때 한 번 걸러냅니다.

## 시작하기

### 요구 사항

| 항목 | 버전 |
|---|---|
| OS | Windows 11, macOS (Apple Silicon · Intel) |
| Node.js | 22 이상 (`.nvmrc`) |
| 패키지 매니저 | npm |
| 서버 개발 | Java 26, Docker Compose (데스크톱 사용자는 필요 없음) |

### 데스크톱 앱 실행

```bash
nvm use
npm ci
npm run dev
```

팀 서버 주소가 없으면 앱 안의 임시 서버로 로그인만 되고 팀 기능은 꺼집니다. 팀 서버에 붙이려면 끝에 `/v1`을 붙인 주소를 넘깁니다.

```bash
CADORA_SERVER_URL=https://<서버 주소>/v1 npm run dev           # macOS
$env:CADORA_SERVER_URL="https://<서버 주소>/v1"; npm run dev    # Windows PowerShell
```

설치 파일에 주소를 넣으려면 빌드할 때 `CADORA_BUILD_SERVER_URL`을 지정합니다.

### 팀 서버 실행

```bash
# 로컬: MySQL과 서버를 함께 띄운다 (DB_PASSWORD, MYSQL_ROOT_PASSWORD 필요)
docker compose up --build
```

운영 배포는 VM 한 대에 Docker Compose로 올립니다. 절차는 [`deploy/vm/README.md`](deploy/vm/README.md)를 봅니다.

### 검사와 패키징

```bash
npm run lint && npm run typecheck && npm test   # CI와 같은 검사
npm run dist                                     # Herdr를 받아 설치 파일을 release/에 만든다
```

## 구조

```
[데스크톱 앱 · Electron · TypeScript]
  ├─ 워크스페이스 관리 ──── 폴더 · 전용 브라우저 세션 · 다운로드 분기 · 환경변수
  ├─ 에이전트 런타임 ────── Herdr 0.9.5 (앱에 포함) · 터미널 xterm.js + node-pty
  ├─ 프로젝트 감시 ──────── @parcel/watcher + git → 변경 분류
  ├─ Hook 수신기 ───────── 127.0.0.1, Claude Code Hooks → 최소 메타데이터
  └─ 팀 실시간 클라이언트 ── WebSocket, 토큰 갱신, 오프라인 대기열
              │ HTTPS + WSS (최소 메타데이터)
              ▼
[팀 서버 · Java 26 · Spring Boot 4.2 · MySQL 8.4]
  ├─ 인증 (GitHub OAuth Device Flow) · 팀 · 멤버 · 초대
  ├─ 공유 설정 버전 관리 · 팀원별 적용 상태
  └─ 이벤트 수신 · 경고 생성 (받는 사람별) · 근거 · 피드백
```

| 경로 | 내용 |
|---|---|
| [`apps/desktop`](apps/desktop) | Electron 데스크톱 앱 (main · preload · renderer, E2E 스크립트) |
| [`apps/server`](apps/server/README.md) | Spring Boot 팀 서버, Flyway 마이그레이션 |
| [`packages/core`](packages/core) | 변경 분류 · 경고 규칙 등 공통 판단 로직 |
| [`packages/protocol`](packages/protocol) | 이벤트 · IPC 계약 |
| [`deploy/vm`](deploy/vm/README.md) | 팀 서버 VM 배포 스크립트 |
| [`docs`](docs) | 요구사항 · 설계 · 인터페이스 문서 |
| [`prototype`](prototype/README.md) | 초기 클릭형 프로토타입 |

## 진행 현황

| 버전 | 날짜 | 내용 |
|---|---|---|
| 0.3 – 0.4 | 11.30 – 12.05 | 개인 워크스페이스, 내장 브라우저, 터미널, macOS 지원 |
| 0.5 | 12.06 | Herdr 연동(앱을 닫아도 에이전트 유지), 팀 서버 연결 |
| 0.6 | 12.07 | 팀 워크스페이스, 초대 코드, 공유 설정 |
| **0.7** | 12.07 | 팀 실시간 현황, 충돌 경고, 내 에이전트에게 전달 · dev 브랜치 통합 |

**다음 (외부 베타 테스트 전)**
- [ ] 설치 파일 서명 · 공증 (Windows 코드 서명 인증서, Apple Developer ID)
- [ ] 요금제 구조 반영(팀 플랜은 팀장만 결제)과 결제 연동

**이후**
- [ ] 팀 일정 공유 (현재 캘린더는 이 PC에만 저장)
- [ ] 비즈니스 플랜: 관리자 콘솔 · SSO
- [ ] 서버 Java LTS 버전 전환

## 문서

| 문서 | 내용 |
|---|---|
| [PRD](docs/PRD.md) | 문제 정의, 요구사항(FR), 범위, 결정 현황 |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | 구성 요소, 기술 선택, 저장소 구조 |
| [API](docs/API.md) | REST · WebSocket · IPC · Hook 인터페이스 |
| [ERD](docs/ERD.md) | 서버 데이터 모델 |
| [CHANGELOG](docs/CHANGELOG.md) | 요구사항·계획 변경 이력 |
| [CONTRIBUTING](CONTRIBUTING.md) | 브랜치 · 커밋 · PR 규칙, CI/CD, 릴리스 |

## 팀

**Team Cadora** — 김건한 · 김동현 · 박범찬 · 윤일준
