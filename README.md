# harness

**"이런 걸 만들고 싶다"** 한 줄을 주면, 요구사항 정리 → 설계 → 테스트 → 구현 → 검증을 **반자동**으로 진행하는 AI 개발 비서.

- 사람이 하는 일은 **승인 2번(설계, 테스트)** 과 **최종 diff 확인**뿐이다.
- 핵심: **구현보다 테스트를 먼저 사람이 승인**한다. 승인된 테스트는 잠기고(해시), AI는 그 테스트를 통과시키는 코드만 쓸 수 있다.
- 하네스 자체는 **API 키 없이** 동작한다. 글쓰기·코딩은 Claude Code 세션이 하고, 하네스는 상태·검증·게이트·테스트 실행 같은 **결정적인 부분**만 맡는다.
- 모든 상태는 대상 저장소의 `.harness/` 텍스트 파일에 있다. **clone만 하면 어느 기기에서든 이어서** 작업할 수 있다.

## 흐름

```mermaid
flowchart LR
  new([harness new]) --> spec[spec<br/>/h-spec]
  spec --> design[design<br/>/h-design]
  design --> g1{{게이트①<br/>approve design}}
  g1 -- reject --> design
  g1 --> tests[tests<br/>/h-tests<br/>전부 red 확인]
  tests --> g2{{게이트②<br/>approve tests<br/>테스트 잠금}}
  g2 -- reject --> tests
  g2 --> build[build<br/>/h-build<br/>작업별 구현 루프]
  build --> verify[verify<br/>/h-verify<br/>+ 교차 리뷰]
  verify -- blocker --> build
  verify --> done([done])
```

```
new → spec → design → [게이트① 사람] → tests → [게이트② 사람, 잠금] → build → verify → done
                                                                      ↑         │
                                                                      └─────────┘ (리뷰 blocker)
어느 단계든 → blocked (사람 확인 대기: 잠금 위반, 시도 초과 등)
```

| 누가 | 무엇을 |
|---|---|
| 사람 | `harness init`, `harness new "..."`, 질문에 답하기, `approve`/`reject` 두 번, 최종 diff 확인 |
| AI (Claude Code) | `/h-spec` `/h-design` `/h-tests` `/h-build` `/h-verify` |
| 하네스 (결정적) | 형식 검사, AC↔작업↔테스트 추적, 테스트 실행·판정, 테스트 잠금, 시도 횟수 제한, 보고서 |

## 설치

필요: **Node 20+**, git. (대상 프로젝트가 Python이면 Python 3 + pytest)

```bash
git clone <이 저장소 URL> harness
```

```bash
cd harness && npm install && npm link
```

`npm install`이 빌드까지 한다(`prepare`). `npm link` 후 어디서든 `harness`, `harness-mcp` 명령을 쓸 수 있다.
전역 설치가 안 되는 PC(PC방 등)에서는 `npm link` 대신 `node <harness 경로>/dist/cli/index.js`로 실행하면 된다.

## 5분 퀵스타트

`examples/calculator`(TypeScript + vitest, `add`만 있는 프로젝트)에 **나눗셈 기능**을 하네스로 추가해 본다.

### 1. 예제 준비 + 초기화 (사람)

```bash
cp -r examples/calculator /tmp/calculator && cd /tmp/calculator && git init -q && npm install
```

```bash
harness init --with-claude
```

스택을 추정해 보여 주고 확인을 받는다(`Y`). 그러면 다음이 생긴다:
- `harness.yaml` — 러너와 하네스가 실행해도 되는 명령
- `.harness/` — 상태 저장소
- `.claude/commands/h-*.md`, `.claude/agents/h-*.md` — 슬래시 커맨드와 서브에이전트
- `.claude/settings.json` — 사람 전용 명령(approve 등)을 Claude Code가 실행하려 하면 사람에게 묻도록 하는 권한 규칙(아래 주의 참고)

> Claude Code 세션 **도중에** `harness init --with-claude`를 실행했다면 **세션을 다시 시작**해야 슬래시 커맨드·서브에이전트와 권한 규칙이 적용된다.

```bash
git add -A && git commit -qm "harness init"
```

### 2. 피처 시작 (사람)

```bash
harness new "calc에 나눗셈 divide 추가. 0으로 나누면 에러"
```

### 3. Claude Code에서 진행

이 디렉터리에서 Claude Code를 열고 순서대로 입력한다. 막히면 언제든 `/h-status`.

| 입력 | 일어나는 일 | 사람이 할 일 |
|---|---|---|
| `/h-spec` | AI가 모호한 점을 최대 5개 질문 → `spec.md`(Given/When/Then AC) 작성 → 검증 → design 단계로 | 질문에 답하기 |
| `/h-design` | `design.md`, `tasks.md`(작업↔AC) 작성 → 검증 → 게이트① 대기 | 읽어 보고 **직접** `harness approve design` (또는 `harness reject design --reason "..."`) |
| `/h-tests` | AC마다 테스트 작성 → 실행해서 **전부 실패(red)** 확인 → 게이트② 대기 | 테스트를 읽고 **직접** `harness approve tests` → 테스트 잠금 |
| `/h-build` | 작업마다 구현 → `harness test` → 실패 로그 보고 수정 → 통과 시 커밋. 최대 3회 실패하면 멈추고 보고 | 보고가 오면 확인 후 `harness resume` |
| `/h-verify` | 전체 테스트·린트·타입체크·추적 검사 → **별도 서브에이전트**가 spec+diff만 보고 교차 리뷰 → `report.md` | 최종 diff 확인 |

> approve/reject/unlock/resume은 **사람 전용**이다. MCP 도구나 슬래시 커맨드에는 없다.
>
> **권한 확인 창은 보안 경계가 아니다.** `harness init --with-claude`는 `.claude/settings.json`의 `permissions.ask`에 사람 전용 명령 규칙을 `Bash(...)`와 `PowerShell(...)` 양쪽으로 넣는다. 이 규칙은 명령 **글자**만 비교한다.
> - 걸리는 형태: `harness approve …`, `npx harness …`, `npx --yes harness …`, `npm exec harness …`, `cmd /c harness …`, `harness.cmd …`, `./node_modules/.bin/harness …`, `bash -c "harness approve …"`, `node …dist/cli/index.js …`(슬래시·역슬래시·따옴표 경로).
> - 안 걸리는 형태: `harness "approve" design`처럼 명령어를 따옴표로 감싸기, 변수나 별도 스크립트로 감싸기. Claude Code가 아닌 에이전트(Codex 등)에는 이 규칙이 아예 적용되지 않는다.
> - 반대로 `echo "harness approve"`처럼 실행이 아닌 명령에도 확인 창이 뜰 수 있다. 확인만 한 번 더 하는 것이라 그대로 둔다.
> - Claude Code 공식 문서([permission-modes](https://code.claude.com/docs/en/permission-modes))상 명시적 `ask` 규칙은 auto·bypassPermissions 모드에서도 확인 창을 띄운다. 비대화형 실행(`claude -p`)에서는 다른 승인 수단을 설정하지 않았다면 `ask`에 걸린 명령이 거부된다.
> - **클라우드 세션(폰·웹)에서 `ask`가 적용되는지는 문서에 설명이 없고 아직 실기 확인 전이다.** AI-DIARY에서 확인 창 없이 승인된 원인도 아직 밝혀지지 않았다.
>
> 그래서 하네스는 이 명령들이 실행된 **환경을 기록**한다. `CLAUDECODE` 환경변수가 있거나 TTY가 없으면 `state.json`에 남기고, 실행 결과·`harness status`·`report.md`에 `⚠ design 승인이 에이전트 환경에서 실행됨(...)` 경고를 띄운다. 터미널(TTY)에서 실행했는데 `CLAUDECODE`가 보이면 계속할지 한 번 더 묻는다. 이것도 차단 장치가 아니라 **흔적 남기기**다.
>
> **경고가 없다고 사람이 승인했다는 증거는 아니다.** 환경변수를 지우고 가짜 TTY를 만들어 실행하거나(예: `env -u CLAUDECODE script -qec "harness approve design" /dev/null`), `CLAUDECODE`를 설정하지 않는 다른 에이전트가 TTY에서 실행하면 경고 없이 `{ "tty": true, "agents": [] }`로 기록된다. 경고는 "의심스러운 실행이 있었다"는 신호로만 쓴다.
>
> **설치 직후 확인법**: 버려도 되는 연습 피처를 하나 만들어 `design_review`까지 진행한 뒤, AI에게 "`harness approve design` 실행해 줘"라고 시켜 본다. 확인 창이 뜨면 **거절**한다. 확인 창 없이 실행됐다면 규칙이 적용되지 않은 것이다(세션 재시작, 명령 형태 확인).

### 4. 언제든 상태 확인

```bash
harness status
```

```
피처: F-001-calc-divide-0 — calc에 나눗셈 divide 추가. 0으로 나누면 에러
단계: tests_review

다음 할 일 (사람): 테스트 파일을 검토하고 승인 또는 반려 (게이트②, 승인 시 테스트 잠금)
  → harness approve tests  |  harness reject tests --reason "..."
```

### CLI만으로 진행하기 (Claude Code 없이)

`spec.md` 등을 직접 쓰고 `harness check spec|design|tests`, `harness advance`, `harness test`, `harness verify`로 진행할 수도 있다. 파일 형식은 [docs/file-formats.md](docs/file-formats.md).

## 명령

| 명령 | 동작 | 실행 주체 |
|---|---|---|
| `harness init [--with-claude] [--runner vitest\|pytest] [--project-root <dir>] [-y]` | 초기화. 하위 폴더(예: `backend/`)가 프로젝트면 `--project-root`([project.root](docs/file-formats.md#projectroot-하위-폴더-대상)) | 사람 |
| `harness new "<요구사항>"` | 피처 생성(`request.md`, 단계=spec) | 사람/AI |
| `harness status` | 현재 단계와 다음 할 일 | 누구나 |
| `harness check spec\|design\|tests` | 형식·추적 검증 | 누구나 |
| `harness advance` | 완료 조건을 만족하면 다음 단계로(게이트 제외) | AI |
| `harness test [--task T-001] [--note "..."]` | 테스트 실행·판정·시도 기록 | AI |
| `harness verify` | 전체 검증 → `report.md` | AI |
| `harness approve design\|tests` | 게이트 승인 | **사람만** |
| `harness reject design\|tests --reason "..."` | 게이트 반려 | **사람만** |
| `harness unlock tests --reason "..."` | 테스트 잠금 해제 → 게이트②로 (build·verify·blocked 단계에서만) | **사람만** |
| `harness resume` | blocked 해제 | **사람만** |

> `done` 이후에는 잠금을 검사하지 않고 `unlock`도 거부된다. 끝난 피처의 테스트를 바꿔야 하면 `harness new "..."`로 새 피처를 만들어 같은 흐름으로 진행한다.

모든 명령은 `--json`을 지원한다. 종료 코드: `0` 성공, `1` 검증 실패, `2` 사용 오류, `3` 내부 오류.

## MCP 서버 (선택)

Claude Code가 하네스를 도구로 직접 부르게 하려면 대상 프로젝트에 `.mcp.json`을 둔다:

```json
{ "mcpServers": { "harness": { "command": "harness-mcp" } } }
```

노출 도구: `harness_status`, `harness_new`, `harness_check`, `harness_advance`, `harness_test`, `harness_verify`, `harness_record_questions`. 사람 전용 명령은 노출하지 않는다.

## 기기를 옮겨 다닐 때

- 상태는 전부 `.harness/` 안에 있다. 작업을 멈출 때 **커밋·푸시**하고, 다른 기기에서 **pull → `harness status`** 하면 된다.
- 테스트 잠금 해시는 줄바꿈(CRLF/LF) 차이를 무시하므로 Windows ↔ 다른 OS를 오가도 오탐하지 않는다.
- `.harness/tmp/`(러너 리포트)만 커밋하지 않는다(`init`이 `.gitignore`에 추가).

## 지원 스택

| runner | 대상 | 비고 |
|---|---|---|
| `vitest` | TypeScript/JavaScript | JSON 리포트를 `--outputFile`로 받음 |
| `pytest` | Python | pytest 내장 `--junitxml` 사용(추가 플러그인 불필요) |

다른 스택은 `Runner` 인터페이스를 구현해 추가한다([docs/file-formats.md](docs/file-formats.md#runner-인터페이스-srccorerunnerstypests)).

## 개발

```bash
npm test && npm run lint && npm run typecheck
```

설계 기준 문서: [AI_agent.md](AI_agent.md) · 진행 상황: [docs/progress.md](docs/progress.md) · 시연 기록: [docs/lessons.md](docs/lessons.md)
