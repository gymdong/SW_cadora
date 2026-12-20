# 기여 가이드

Cadora 저장소의 브랜치·커밋·PR 규칙, CI/CD, 릴리스 절차, 저장소 관리자 설정을 정리한 문서입니다. 제품 소개와 실행 방법은 [README](README.md)를 봅니다.

## 브랜치

```
feat/*, fix/* ──PR(squash, 자동 머지)──▶ dev ──PR(merge commit, 직접 병합)──▶ main ──태그──▶ Release
hotfix/*      ──PR(직접 병합)──────────────────────────────────────────────▶ main
```

| 브랜치 | 역할 | 병합 방식 |
|---|---|---|
| `dev` (기본 브랜치) | 개발 통합. 모든 작업 PR의 대상 | squash, CI·PR 제목 통과 시 **자동 머지** |
| `main` | 최종본(릴리스). `dev`·`hotfix/*`에서 온 PR만 허용 | **merge commit**, 관리자가 직접 병합 |
| `<type>/<이슈번호>-<설명>` | 이슈별 작업 브랜치 — 예: `feat/24-workspace-storage`, `fix/20-pty-kill-tree` | — |

- `dev`→`main`은 반드시 **"Create a merge commit"**으로 병합합니다. squash하면 두 브랜치 히스토리가 갈라져 다음 릴리스 PR에서 충돌이 납니다.
- `hotfix/*`로 `main`을 고쳤다면 같은 변경을 `dev`에도 PR로 반영합니다.
- 작업이 끝난 브랜치는 병합 후 삭제합니다(저장소 설정에서 자동 삭제).

## 커밋 / PR 제목

[Conventional Commits](https://www.conventionalcommits.org/ko/) 형식을 사용합니다. squash merge 시 **PR 제목이 그대로 커밋 메시지**가 되므로 PR 제목은 CI에서 검사합니다.

```
feat(workspace): 워크스페이스별 브라우저 세션 분리 (FR-02)
fix(terminal): Windows 프로세스 트리 종료 누락 수정
release: v0.1.0                      # dev → main
```

허용 type: `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert` `release`

## PR 흐름

1. 이슈 생성 (기능 요청 템플릿에 FR 번호·우선순위 기입)
2. 이슈마다 `dev`에서 `<type>/<이슈번호>-<설명>` 브랜치를 만들고 해당 이슈를 기준으로 작업한다. 하나의 이슈를 기준으로 PR 하나를 `dev`에 생성하고 PR 템플릿에 관련 이슈를 연결한다. PR 병합으로 이슈가 완료될 때는 `Closes #24`처럼 종료 키워드를 사용한다.
3. PR을 열면 자동 머지가 켜지고, **CI(`ci-passed`)와 PR 제목 검사(`pr-title`)가 통과하면 자동으로 squash merge** 후 브랜치 삭제 (리뷰 승인은 필수 아님)
4. 아직 머지되면 안 되는 PR은 **Draft**로 열거나 Draft로 전환 → 자동 머지 해제. Ready for review로 바꾸면 다시 켜짐
5. 릴리스할 때 `dev` → `main` PR(`release: vX.Y.Z`)을 열고 관리자가 merge commit으로 병합
6. Dependabot은 `dev`로 PR을 올립니다. 메이저 업데이트는 자동 머지되지 않으므로 직접 검토 후 머지

## 요구사항과 문서 변경

기존 요구사항이나 문서의 기존 내용을 변경해야 할 때는 다음 순서를 따릅니다.

1. 변경 전에 사용자에게 **변경 사항, 변경할 문서, 관련 이슈 번호, 변경 전 내용과 변경 후 내용**을 알리고 승인을 받습니다. 관련 이슈가 없으면 없다고 명시합니다.
2. 승인을 받으면 `docs/API.md`, `docs/ARCHITECTURE.md`, `docs/ERD.md`, `docs/PRD.md` 등 해당 기준 문서에 변경 내용을 바로 반영합니다.
3. 기존 요구사항 또는 GitHub 이슈의 내용·상태·담당자가 실제로 변경된 경우에만 [`docs/CHANGELOG.md`](docs/CHANGELOG.md)에 기록합니다. 요구사항과 이슈가 각각 변경됐는지, 관련 문서와 이슈에 실제 반영됐는지를 명시하고 이유·영향을 함께 적습니다. 반영하지 못한 항목은 미반영 상태와 이유를 기록합니다. 요구사항·이슈를 바꾸지 않는 문서 표현 수정이나 상세화는 기록하지 않습니다.

기존 요구사항이나 문서 내용을 변경하지 않는 **새로운 내용의 추가**는 위 절차에 따른 사전 승인이 필요하지 않습니다. 추가 내용이 기존 내용과 충돌하거나 기존 의미를 바꾸면 기존 내용의 변경으로 취급합니다. 구현에 영향을 주는 변경은 관련 팀원과 조율합니다.

## npm 스크립트 규약

CI/CD는 아래 스크립트 이름을 기준으로 동작합니다. 스크립트가 없거나 실패하면 CI가 실패합니다.

| 스크립트 | 용도 | 사용처 |
|---|---|---|
| `lint` | ESLint 정적 검사 | CI |
| `typecheck` | `tsc --noEmit` | CI |
| `test` | 단위/통합 테스트(Vitest) | CI |
| `build` | 앱 번들 빌드 | CI |
| `dist` | Herdr 내려받기 → electron-builder 패키징, 결과물은 `release/` | CD |

설치 파일은 저장소 루트 `release/`에 만듭니다(`apps/desktop/electron-builder.yml`의 `directories.output: ../../release`).

## CI/CD

| 워크플로 | 트리거 | 하는 일 |
|---|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | `dev`·`main` PR/push | Windows에서 `npm ci` → lint → typecheck → test → build. 브랜치 보호용 단일 체크 `ci-passed` |
| [`pr-lint.yml`](.github/workflows/pr-lint.yml) | PR 생성·수정 | PR 제목 Conventional Commits 검사(`pr-title`), `main` PR 출처 검사(`source-branch`) |
| [`auto-merge.yml`](.github/workflows/auto-merge.yml) | `dev` PR 생성·Draft 전환 | Draft가 아닌 PR에 auto-merge(squash) 활성화, Draft 전환 시 해제. Dependabot은 patch/minor만 |
| [`discord-notify.yml`](.github/workflows/discord-notify.yml) | PR 열림·머지·닫힘, CI 실패 | Discord 채널로 알림 (`DISCORD_WEBHOOK_URL` 필요) |
| [`cd.yml`](.github/workflows/cd.yml) | `main` push, `v*` 태그, 수동 실행 | Windows 설치 파일 빌드 → Actions artifact 업로드. 태그면 GitHub Release(draft) 생성 |
| [`demo-mac.yml`](.github/workflows/demo-mac.yml) | `demo/**` push, 수동 실행 | macOS(Apple Silicon·Intel) 앱 빌드 후 실제로 띄워 점검, zip을 artifact로 보관. ad-hoc 서명, 공증 없음 |

> 자동 머지는 `GITHUB_TOKEN`으로 이루어져 `dev` push CI와 "머지됨" Discord 알림을 트리거하지 않습니다. `main` 병합은 사람이 하므로 CD·알림이 정상 동작합니다.

서버(`apps/server`)는 Java 26 Gradle 빌드로, 배포는 [`deploy/vm`](deploy/vm/README.md)의 Docker Compose 스크립트로 합니다.

## 릴리스

```bash
# dev → main PR 을 merge commit 으로 병합한 뒤
git checkout main && git pull
npm version minor          # package.json 버전 갱신 + 태그 생성
git push --follow-tags     # cd.yml 이 Release 초안 생성 → 확인 후 Publish
```

## 저장소 초기 설정 (관리자 1회)

1. **Settings → General**
   - Default branch: `dev`
   - Pull Requests: `Allow merge commits`·`Allow squash merging` 켜기, `Allow rebase merging` 끄기
   - `Allow auto-merge`, `Automatically delete head branches` 켜기
2. **Settings → Branches → 보호 규칙**
   - `dev`: Require a pull request (필수 승인 0명), status checks `ci-passed`, `pr-title`
   - `main`: Require a pull request (필수 승인 0명), status checks `ci-passed`, `pr-title`, `source-branch`
3. **라벨 생성**: `feature`, `bug`
4. **(선택) Secrets**
   - `AUTOMERGE_TOKEN`: GitHub App 토큰 또는 fine-grained PAT. 등록하면 `dev` 자동 머지 후에도 CI·알림이 트리거됩니다.
   - `DISCORD_WEBHOOK_URL`: Discord 서버 설정 → 연동 → 웹후크 → 새 웹후크(알림 받을 채널 선택) → URL 복사 후 `gh secret set DISCORD_WEBHOOK_URL`로 등록
   - `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`: Windows 코드 서명 인증서 (없으면 미서명 빌드)

<details>
<summary>gh CLI로 설정하기</summary>

```bash
REPO=gymdong/SW_cadora

gh api -X POST repos/$REPO/git/refs -f ref=refs/heads/dev \
  -f sha=$(gh api repos/$REPO/git/ref/heads/main -q .object.sha)

gh repo edit $REPO --default-branch dev \
  --enable-squash-merge --enable-merge-commit --enable-rebase-merge=false \
  --enable-auto-merge --delete-branch-on-merge

gh label create feature --color 1D76DB -R $REPO
gh label create bug     --color D73A4A -R $REPO

protect() {  # $1=branch, $2=checks JSON array
  gh api -X PUT repos/$REPO/branches/$1/protection --input - <<EOF
{
  "required_status_checks": { "strict": true, "contexts": $2 },
  "enforce_admins": false,
  "required_pull_request_reviews": { "required_approving_review_count": 0 },
  "restrictions": null
}
EOF
}
protect dev  '["ci-passed","pr-title"]'
protect main '["ci-passed","pr-title","source-branch"]'
```

</details>
