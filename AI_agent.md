# AI_agent.md — 하네스(Harness) 제작 지침

> 이 문서는 Claude Code가 읽고 "하네스"를 만들기 위한 요구사항·설계·제작 지침서다.
> 이 저장소에서는 CLAUDE.md 대신 이 파일을 기준 문서로 사용한다. 작업을 시작하기 전에 이 파일 전체를 읽는다.
> 문서에 적힌 결정은 따른다. 문서와 현실이 충돌하거나 "열린 결정" 항목에 해당하면 구현을 멈추고 사용자에게 질문한다.

---

## 1. 프로젝트 개요

**하네스**는 사용자가 어떤 프로젝트든 "이런 걸 만들고 싶다"고 요구사항을 주면,
요구사항 정리 → 설계 → 테스트케이스 작성 → 구현 → 검증까지를 **반자동**으로 진행해 주는 AI 개발 비서다.

- 사람이 개입하는 곳은 **승인 게이트 2곳(설계, 테스트)** 과 **최종 diff 확인**뿐이다.
- 핵심 아이디어: **구현 코드보다 테스트를 먼저 사람이 승인**한다. 승인된 테스트가 곧 명세이므로 AI가 짠 코드가 맞는지 객관적으로 판정할 수 있다.
- 여러 프로젝트에서 재사용한다. 대상 프로젝트의 언어/스택은 `harness.yaml`로 지정한다.
- 나중에 CLT(Claude Lead Team, 멀티 AI 협업 프레임워크)와 합쳐진다. 하네스는 앞단(요구사항→설계→테스트), CLT는 뒷단(구현·리뷰를 여러 AI에 분배)이다. 지금은 CLT 없이 단독으로 동작해야 하며, 연결 지점만 열어 둔다.

### 사용자 환경 제약 (설계에 반영할 것)
- 사용자는 노트북이 없다. 평일엔 PC방·폰·태블릿, 주말에 본가 컴퓨터를 쓴다.
- 따라서 **모든 상태는 대상 프로젝트 저장소 안의 파일(`.harness/`)로 저장**한다. 로컬 DB, 전역 설정, 머신 고유 경로에 의존하지 않는다. 저장소를 clone하면 어느 기기에서든 이어서 작업할 수 있어야 한다.
- 하네스 자체는 **API 키 없이** 동작한다. LLM 작업은 Claude Code 세션(슬래시 커맨드·서브에이전트)이 수행하고, 하네스는 결정적(deterministic) 부분만 담당한다. (4장 참고)

---

## 2. 용어

| 용어 | 뜻 |
|---|---|
| 대상 프로젝트 | 하네스를 적용해 개발하려는 프로젝트(저장소) |
| 피처(feature) | 한 번의 요구사항 단위. `.harness/features/<id>/` 하나가 피처 하나 |
| AC | Acceptance Criterion. 완료 조건 하나. ID는 `AC-001`처럼 피처 안에서 순번 |
| 게이트 | 사람 승인이 필요한 정지 지점. 게이트①=설계, 게이트②=테스트 |
| 테스트 잠금 | 게이트② 승인 시점의 테스트 파일 해시를 기록해, 이후 구현 단계에서 테스트 수정을 막는 장치 |
| 러너 | 대상 프로젝트의 테스트/린트/타입체크를 실행하고 결과를 표준 형식으로 돌려주는 어댑터 |

---

## 3. 요구사항

### 3.1 기능 요구사항 (FR)

**FR-1 피처 생성**
- `harness new "<한 줄 요구사항>"`으로 피처를 만든다. ID는 `F-001`처럼 순번이며 슬러그를 붙인다(`F-001-user-login`).
- 대상 프로젝트에 `.harness/`가 없으면 `harness init`을 먼저 안내한다.

**FR-2 요구사항 정리(spec)**
- AI가 요구사항을 읽고, 모호한 점은 **질문 목록**으로 만들어 사용자에게 묻는다. 질문은 한 번에 최대 5개, 선택지가 있으면 선택지를 제시한다.
- 답변을 반영해 `spec.md`를 만든다. 완료 조건(AC)은 반드시 Given/When/Then 형식이며 각 AC에 ID가 붙는다.
- 범위 밖(non-goals)을 명시한다.
- 이 단계는 사람 승인이 없다(질문-답변은 하되 게이트는 아님).

**FR-3 설계(design) + 작업 분할(tasks)**
- `spec.md`를 입력으로 `design.md`(구조, 모듈, 인터페이스, 데이터 모델, 에러 처리, 의존성)와 `tasks.md`(작업 목록)를 만든다.
- `tasks.md`의 각 작업은 **하나 이상의 AC를 가리킨다**. 어떤 AC에도 연결되지 않은 작업과, 어떤 작업에도 연결되지 않은 AC는 검증 오류다.
- 작업 하나는 "한 번의 구현 루프로 끝낼 수 있는 크기"여야 한다(대략 파일 1~3개 변경).
- **게이트①**: 사용자가 `harness approve design`을 실행해야 다음 단계로 간다. 반려하면 사유를 `design.feedback.md`에 남기고 재설계한다.

**FR-4 테스트 먼저(tests)**
- 모든 AC마다 최소 1개의 테스트를 만든다. 테스트 이름 또는 바로 위 주석에 `AC-001`을 포함해 **AC↔테스트가 추적**되게 한다.
- 정상 경로뿐 아니라 경계값·실패 경로 테스트를 AC당 가능한 만큼 포함한다. 테스트 목적은 AC 검증이지 구현 세부 검증이 아니다.
- 하네스는 테스트를 실행해 **전부 실패(red)** 하는지 확인한다. 이미 통과하는 테스트가 있으면 경고한다(무의미한 테스트이거나 구현이 이미 존재).
- 테스트가 구문 오류 등으로 아예 실행되지 못하는 경우는 "실패"가 아니라 "오류"로 구분해 되돌려 보낸다.
- **게이트②**: 사용자가 `harness approve tests`를 실행하면 테스트 파일 해시가 `lock.json`에 기록된다(테스트 잠금).

**FR-5 구현 루프(build)**
- `tasks.md`의 작업을 순서대로 하나씩 구현한다. 작업마다: 구현 → 러너로 테스트 실행 → 실패 시 실패 로그를 근거로 수정 → 재실행.
- **잠긴 테스트 파일은 수정할 수 없다.** 구현 중 해시가 바뀌면 하네스가 루프를 중단시키고 사용자에게 보고한다. 테스트 자체가 틀렸다고 판단되면 구현자는 수정하지 말고 `test-change-request.md`에 사유를 적어 게이트②로 되돌린다.
- 한 작업의 최대 시도 횟수는 `harness.yaml`의 `build.maxAttempts`(기본 3). 초과하면 **멈추고 사용자에게 보고**한다(마지막 실패 로그, 시도 요약, 의심 원인 포함). 임의로 테스트를 약화시키거나 건너뛰지 않는다.
- 작업 하나가 끝날 때마다 git 커밋을 만든다(메시지에 피처 ID와 작업 ID 포함).

**FR-6 검증(verify)**
- 다음을 모두 실행하고 `report.md`로 요약한다:
  1. 전체 테스트(AC 테스트 + 기존 프로젝트 테스트 회귀)
  2. 린트, 타입체크(설정된 경우)
  3. AC↔테스트↔작업 추적 매트릭스 검사(빠진 연결 없음)
  4. 커버리지(설정된 경우, 임계값 미달 시 경고)
  5. **교차 리뷰**: 구현을 쓴 세션과 **별도의 서브에이전트**(컨텍스트를 공유하지 않는 세션)가 diff와 spec만 보고 리뷰한다. 지적은 `review.md`에 심각도(blocker/major/minor)로 남긴다.
- blocker가 있으면 build 루프로 되돌린다(전체 되돌림은 최대 `verify.maxReviewRounds`, 기본 2회). 초과하면 사용자에게 보고한다.
- 통과하면 상태를 `done`으로 두고 최종 diff 요약을 사용자에게 제시한다.

**FR-7 상태 조회·재개**
- `harness status`는 현재 피처, 단계, 다음에 해야 할 일(누가: 사람/AI, 무엇을)을 한 화면에 보여 준다.
- 어떤 기기에서든 저장소를 열고 `harness status`만 실행하면 이어서 진행할 수 있어야 한다.

**FR-8 프로젝트 초기화**
- `harness init`은 `.harness/`와 `harness.yaml`을 만든다. 대상 프로젝트의 파일을 감지해 스택(러너)을 추정하고, 사용자에게 확인받은 뒤 기록한다.
- 슬래시 커맨드·서브에이전트 정의 파일을 대상 프로젝트의 `.claude/` 아래에 설치하는 옵션(`--with-claude`)을 제공한다.

**FR-9 접근 방식 3종**
- 같은 기능을 (a) Claude Code 슬래시 커맨드/서브에이전트, (b) CLI, (c) MCP 서버로 제공한다. 세 접근 방식은 모두 **같은 core 라이브러리**를 호출하며 로직을 중복 구현하지 않는다.

### 3.2 비기능 요구사항 (NFR)

- **NFR-1 이식성**: 상태는 전부 저장소 내 텍스트 파일. 절대경로 금지(상대경로만). 줄바꿈 LF.
- **NFR-2 재현성**: 같은 파일 상태에서 `harness status`와 게이트 판정 결과는 항상 같아야 한다(결정적 로직에 LLM을 섞지 않는다).
- **NFR-3 안전성**: 하네스는 대상 프로젝트 밖의 파일을 건드리지 않는다. 테스트 실행은 대상 프로젝트 디렉터리에서만, `harness.yaml`에 적힌 명령만 실행한다. 사용자가 승인하지 않은 외부 네트워크 호출을 하지 않는다.
- **NFR-4 투명성**: 모든 단계의 산출물과 판단 근거는 파일로 남는다. 사람이 `.harness/`만 읽어도 무슨 일이 있었는지 알 수 있어야 한다.
- **NFR-5 확장성**: 러너(스택 지원)와 구현자(Claude Code 외 AI)를 인터페이스 뒤에 두어, 코어 수정 없이 추가할 수 있다.
- **NFR-6 최소 의존성**: 외부 패키지는 7장에 명시한 것만 쓴다. 추가하려면 사용자에게 먼저 묻는다.

### 3.3 비목표 (지금은 만들지 않는다)
- 웹 UI, 대시보드
- Antigravity 연동 (CLT 합류 시 추가)
- LLM API를 직접 호출하는 코드 (Claude Code 세션이 LLM 역할을 한다)
- 병렬 다중 피처 동시 진행 (피처는 한 번에 하나만 `active`)
- 배포/CI 자동화 (후순위)

---

## 4. 핵심 설계 결정

### 4.1 하네스는 "결정적 오케스트레이터", LLM 작업은 Claude Code가 한다
- **core(하네스)가 하는 일**: 상태 관리, 파일 규격 검증, 게이트 판정, 테스트 실행과 결과 해석, 테스트 잠금(해시), 추적 매트릭스 검사, 보고서 조립.
- **Claude Code가 하는 일**: 요구사항 질문, spec/design/tests/구현 작성, 리뷰. 이는 슬래시 커맨드와 서브에이전트의 **프롬프트(마크다운 파일)** 로 정의한다.
- 이렇게 나누는 이유: API 키·과금 없이 쓸 수 있고, 판정 로직은 재현 가능하게 유지되며, 나중에 구현자를 Codex 등으로 바꿔 끼우기 쉽다.

### 4.2 상태 머신
피처 하나의 상태(`state.json`의 `phase`):

```
new → spec → design → design_review(게이트①) → tests → tests_review(게이트②)
    → build → verify → done
                ↑        │
                └────────┘ (blocker 시 build로 되돌림)
어느 단계에서든 → blocked (사용자 보고 대기)
```

- 허용된 전이만 가능하다. 코어는 전이 규칙을 한 곳(`transitions.ts`)에서 정의하고, 허용되지 않은 전이는 오류로 거부한다.
- `blocked`에는 사유(`blockedReason`)와 재개 시 돌아갈 단계(`resumePhase`)를 함께 저장한다.
- 게이트 단계(`design_review`, `tests_review`)는 **사람의 `approve` 명령 없이는 절대 통과하지 않는다.** AI 쪽 도구(MCP 포함)에는 approve 기능을 노출하지 않는다.

### 4.3 테스트 잠금
- 게이트② 승인 시 `tests/` 중 해당 피처의 테스트 파일 전부의 SHA-256을 `lock.json`에 기록한다.
- build/verify 단계 진입·종료 때마다 해시를 재검증한다. 불일치 시 `blocked`로 전환하고 어떤 파일이 바뀌었는지 보고한다.
- 정당한 테스트 수정이 필요하면 `harness unlock tests --reason "<사유>"`(사람만 실행 가능)로 게이트②로 되돌린 뒤 재승인한다. unlock은 build·verify·blocked 단계에서만 허용한다(tests 단계에서 허용하면 "전부 red 확인"을 건너뛴다).
- `done` 이후에는 잠금을 검사하지 않고 unlock도 거부한다. 끝난 피처의 테스트 변경은 `harness new`로 새 피처를 만들어 진행한다.

### 4.4 AC↔테스트 추적
- spec의 AC ID가 기준이다. 테스트는 이름 또는 주석에 AC ID를 포함해야 한다(예: `it("AC-001: 올바른 비밀번호로 로그인하면 토큰을 반환한다", ...)`).
- 코어는 러너 결과와 테스트 소스에서 AC ID를 추출해 매트릭스를 만든다. 테스트가 없는 AC, AC ID가 없는 테스트는 경고/오류다.

---

## 5. 디렉터리 구조

### 5.1 하네스 저장소(이 프로젝트)

```
harness/
├─ AI_agent.md                  # 이 문서
├─ package.json
├─ tsconfig.json
├─ src/
│  ├─ core/                     # 결정적 로직. 외부 I/O는 얇게
│  │  ├─ state.ts               # state.json 읽기/쓰기, 스키마 검증
│  │  ├─ transitions.ts         # 상태 머신 전이 규칙
│  │  ├─ gates.ts               # 게이트 판정, approve/unlock
│  │  ├─ lock.ts                # 테스트 해시 잠금
│  │  ├─ trace.ts               # AC↔테스트↔작업 추적 매트릭스
│  │  ├─ spec.ts                # spec.md 파싱/검증(AC 추출)
│  │  ├─ tasks.ts               # tasks.md 파싱/검증
│  │  ├─ report.ts              # report.md 조립
│  │  ├─ config.ts              # harness.yaml 로드/검증
│  │  └─ runners/
│  │     ├─ types.ts            # Runner 인터페이스
│  │     ├─ vitest.ts
│  │     └─ pytest.ts
│  ├─ cli/                      # commander 기반 CLI
│  │  └─ index.ts
│  ├─ mcp/                      # MCP 서버 (stdio)
│  │  └─ server.ts
│  └─ templates/                # init이 복사하는 파일들
│     ├─ harness.yaml
│     ├─ claude/commands/*.md   # 슬래시 커맨드 프롬프트
│     └─ claude/agents/*.md     # 서브에이전트 프롬프트
├─ tests/                       # 하네스 자체 테스트 (vitest)
│  ├─ core/...
│  └─ fixtures/                 # 샘플 대상 프로젝트들
└─ docs/
   └─ file-formats.md           # 8장 규격의 정식 문서(구현하면서 갱신)
```

### 5.2 대상 프로젝트 안에 생기는 것

```
<대상 프로젝트>/
├─ harness.yaml
├─ .harness/
│  ├─ index.json                # 피처 목록, 현재 active 피처 ID, 다음 순번
│  └─ features/
│     └─ F-001-user-login/
│        ├─ request.md          # 사용자 원문 요구사항
│        ├─ questions.md        # AI 질문과 사용자 답변
│        ├─ spec.md
│        ├─ design.md
│        ├─ tasks.md
│        ├─ state.json
│        ├─ lock.json           # 테스트 해시 (게이트② 이후)
│        ├─ attempts/           # build 시도별 로그 (T-001-a1.log ...)
│        ├─ test-change-request.md   # (필요 시)
│        ├─ review.md
│        └─ report.md
└─ .claude/                     # init --with-claude 시
   ├─ commands/                 # /h-spec /h-design /h-tests /h-build /h-verify /h-status
   └─ agents/                   # h-spec-writer, h-designer, h-test-writer, h-implementer, h-reviewer
```

- 피처 테스트 파일은 대상 프로젝트의 **기존 테스트 디렉터리 관례**를 따른다(`harness.yaml`의 `tests.dir`). 어느 파일이 어느 피처 소유인지는 `tasks.md` 상단의 `test_files:` 목록과 `lock.json`이 기록한다.

---

## 6. 기술 스택 (하네스 자체)

- 언어/런타임: **TypeScript, Node 20+**, ESM
- CLI: `commander`
- 스키마 검증: `zod`
- YAML: `yaml`
- MCP: `@modelcontextprotocol/sdk` (stdio 서버)
- 테스트: `vitest`
- 린트/포맷: `eslint` + `prettier` (설정은 최소한으로)
- 빌드: `tsup` 또는 `tsc` 중 하나만 사용(`tsc` 우선). 번들러가 꼭 필요해질 때만 `tsup`을 도입한다.
- 위 목록 밖의 패키지를 추가하려면 사용자에게 먼저 묻는다.

처음 지원하는 **대상 프로젝트 러너**: `vitest`(TypeScript/JS), `pytest`(Python). 그 외는 Runner 인터페이스로 나중에 추가한다.

---

## 7. 파일 규격

> 정식 규격은 구현하면서 `docs/file-formats.md`에 반영한다. 아래는 초기 기준이다.

### 7.1 harness.yaml

```yaml
version: 1
project:
  name: my-project
runner: vitest            # vitest | pytest
commands:                 # 하네스가 실행해도 되는 명령은 여기 적힌 것뿐
  test: "npx vitest run --reporter=json --outputFile=.harness/tmp/vitest.json"
  lint: "npx eslint ."            # 선택
  typecheck: "npx tsc --noEmit"   # 선택
  coverage: ""                    # 선택, 비우면 건너뜀
tests:
  dir: "tests"
  coverageThreshold: 0            # 0이면 임계값 검사 안 함
build:
  maxAttempts: 3
verify:
  maxReviewRounds: 2
  timeoutMs: 300000               # 명령 타임아웃(기본 5분)
implementer: claude-code          # 확장 지점. 지금은 claude-code만
```

### 7.2 state.json

```json
{
  "featureId": "F-001-user-login",
  "phase": "tests_review",
  "blocked": null,
  "approvals": {
    "design": { "at": "2026-11-23T15:00:00+09:00", "by": "user" },
    "tests": null
  },
  "build": { "currentTask": null, "attempts": {} },
  "verify": { "reviewRounds": 0 },
  "history": [
    { "at": "...", "from": "design_review", "to": "tests", "actor": "user", "note": "approve design" }
  ]
}
```

- zod 스키마로 검증한다. 손상되었거나 스키마에 안 맞으면 명확한 오류 메시지와 함께 중단한다(자동 복구 금지).
- 쓰기는 임시 파일에 쓴 뒤 rename하는 방식으로 원자적으로 한다.

### 7.3 spec.md

```markdown
# <피처 제목>

## 배경/목표
...

## 범위 밖 (Non-goals)
- ...

## 완료 조건
### AC-001: <한 줄 제목>
- Given: ...
- When: ...
- Then: ...

### AC-002: ...
```

- 파서는 `### AC-NNN:` 헤딩과 Given/When/Then 세 줄을 필수로 검사한다. 형식이 틀리면 줄 번호와 함께 오류를 낸다.
- AC ID는 한 번 부여하면 바꾸지 않는다(삭제 시 번호를 재사용하지 않는다).

### 7.4 tasks.md

```markdown
test_files:
  - tests/auth/login.test.ts

## T-001: <작업 제목>
- covers: AC-001, AC-002
- files: src/auth/login.ts
- done_when: 위 AC의 테스트가 통과한다

## T-002: ...
```

### 7.5 러너 결과 표준 형식 (Runner 인터페이스)

```ts
interface RunResult {
  status: "pass" | "fail" | "error";     // error = 실행 자체 실패(구문 오류 등)
  tests: { id: string; name: string; acIds: string[]; status: "pass" | "fail" | "skip"; message?: string }[];
  rawLogPath: string;                     // 원본 로그 저장 위치
}
interface Runner {
  run(opts: { cwd: string; files?: string[] }): Promise<RunResult>;
}
```

- 러너는 `harness.yaml`의 명령을 실행하고 JSON 리포터 출력을 `RunResult`로 변환한다.
- 명령 실행 시 타임아웃(기본 5분)을 둔다. 쉘 인젝션을 피하려고 `harness.yaml`의 명령 문자열만 쓰고, 사용자 입력을 명령에 이어 붙이지 않는다.

---

## 8. 인터페이스

### 8.1 CLI

| 명령 | 동작 | 실행 주체 |
|---|---|---|
| `harness init [--with-claude]` | 초기화 | 사람 |
| `harness new "<요구사항>"` | 피처 생성(`request.md`, state=`spec`) | 사람/AI |
| `harness status` | 현재 단계와 다음 할 일 | 누구나 |
| `harness check spec\|design\|tests` | 해당 산출물의 형식·추적 검증 | 누구나 |
| `harness advance` | 현재 단계가 완료 조건을 만족하면 다음 단계로 전이(게이트 제외) | AI |
| `harness approve design\|tests` | 게이트 승인 | **사람만** |
| `harness reject design\|tests --reason "..."` | 게이트 반려 | **사람만** |
| `harness unlock tests --reason "..."` | 테스트 잠금 해제 → 게이트②로 (build·verify·blocked 단계에서만) | **사람만** |
| `harness test [--task T-001]` | 러너 실행, 결과 요약, 시도 횟수 기록 | AI |
| `harness verify` | 6장 FR-6 전체 실행, `report.md` 생성 | AI |
| `harness resume` | blocked 해제(사유 해결 후) | **사람만** |

- "사람만" 명령은 CLI에만 존재한다. MCP 도구 목록과 서브에이전트에게는 노출하지 않는다.
- 모든 명령은 `--json` 옵션으로 기계 판독 가능한 출력을 지원한다(슬래시 커맨드가 파싱).
- 종료 코드: 0 성공, 1 검증 실패(사용자 조치 필요), 2 사용 오류, 3 내부 오류.

### 8.2 MCP 서버 (stdio)

도구(읽기/AI용만 노출):
- `harness_status`
- `harness_new`
- `harness_check` (spec/design/tests)
- `harness_advance`
- `harness_test`
- `harness_verify`
- `harness_record_questions` (질문/답변을 `questions.md`에 기록)

노출하지 않는 것: approve, reject, unlock, resume (사람 전용).

### 8.3 Claude Code 슬래시 커맨드 / 서브에이전트

슬래시 커맨드(마크다운 프롬프트 파일, `src/templates/claude/commands/`):

| 커맨드 | 하는 일 |
|---|---|
| `/h-status` | `harness status --json` 실행 후 다음 할 일 안내 |
| `/h-spec` | 요구사항 읽기 → 질문(최대 5개) → 답변 반영 → `spec.md` 작성 → `harness check spec` |
| `/h-design` | `spec.md` → `design.md`, `tasks.md` 작성 → `harness check design` → 사용자에게 승인 요청 안내 |
| `/h-tests` | 승인된 설계 → 테스트 작성 → `harness test`로 전부 red 확인 → 승인 요청 안내 |
| `/h-build` | 작업 단위 구현 루프. 아래 규칙 준수 |
| `/h-verify` | `harness verify` 실행 + 별도 서브에이전트로 교차 리뷰 |

서브에이전트(`src/templates/claude/agents/`):
- `h-spec-writer`, `h-designer`, `h-test-writer`, `h-implementer`, `h-reviewer`
- **`h-reviewer`는 구현 세션의 대화 맥락을 받지 않는다.** 입력은 `spec.md`, `design.md`, `git diff`뿐이다. 이것이 "교차 리뷰"의 정의다.
- 각 에이전트 프롬프트에는 해당 단계의 입출력 파일, 금지 사항(예: implementer는 잠긴 테스트 수정 금지), 완료 기준을 명시한다.

`/h-build`의 규칙(프롬프트에 반드시 포함):
1. `harness status`로 현재 작업 확인 → 해당 작업의 AC와 테스트만 읽는다.
2. 구현 → `harness test --task T-00X` → 실패면 실패 로그를 근거로 원인을 가설로 적고 수정.
3. 잠긴 테스트·`harness.yaml`·`.harness/` 파일은 수정하지 않는다.
4. 시도 횟수가 `maxAttempts`에 도달하면 즉시 멈추고 보고한다. 우회하지 않는다.
5. 작업 통과 시 커밋하고 다음 작업으로 간다. 모든 작업이 끝나면 `harness advance`.

---

## 9. 제작 순서 (마일스톤)

각 마일스톤은 **완료 조건을 만족해야 다음으로 넘어간다.** 각 단계에서 사용자에게 간단히 보고하고 진행한다.

### M0. 뼈대
- 저장소 초기화, TypeScript/vitest/eslint/prettier 설정, 디렉터리 구조 생성.
- 완료 조건: `npm test`가 빈 테스트 하나로 통과, `npm run lint` 통과.

### M1. core: 상태·규격 (CLI 없이 라이브러리만)
- `config.ts`, `state.ts`, `transitions.ts`, `spec.ts`, `tasks.ts`, `trace.ts`를 **테스트 먼저** 작성하며 구현.
- 완료 조건: 잘못된 spec/tasks/state에 대해 줄 번호가 있는 오류가 나오고, 허용되지 않은 상태 전이가 거부되며, AC↔작업↔테스트 매트릭스의 누락이 검출된다. 관련 단위 테스트 전부 통과.

### M2. 러너 + 테스트 잠금
- `runners/vitest.ts`, `runners/pytest.ts`, `lock.ts`, `gates.ts`.
- 완료 조건: `tests/fixtures/`의 샘플 대상 프로젝트(vitest용 1개, pytest용 1개)에서 러너가 `RunResult`를 올바르게 돌려주고, "전부 red 확인"과 "해시 변조 감지"가 동작한다.

### M3. CLI
- 8.1의 명령 전부. "사람만" 명령 분리.
- 완료 조건: 샘플 프로젝트에서 `init → new → (파일 수동 작성) → check → approve design → ... → verify`를 CLI만으로 끝까지 통과시키는 통합 테스트가 있다.

### M4. Claude Code 템플릿 (슬래시 커맨드 + 서브에이전트)
- `src/templates/claude/` 프롬프트 작성, `init --with-claude` 설치 기능.
- 완료 조건: 샘플 프로젝트에 설치 후, 사용자가 `/h-spec`부터 `/h-verify`까지 실제로 한 피처를 끝까지 진행해 본다(수동 시연). 시연 결과의 문제점을 `docs/lessons.md`에 기록하고 프롬프트를 고친다.

### M5. MCP 서버
- 8.2의 도구. 사람 전용 명령은 노출 금지.
- 완료 조건: MCP 클라이언트(Claude Code)에서 `harness_status`, `harness_check`가 호출되고, approve류 도구가 목록에 없음을 확인하는 테스트가 있다.

### M6. 마무리
- README(설치, 5분 퀵스타트, 흐름도), `docs/file-formats.md` 정리, 예제 대상 프로젝트 1개.
- 완료 조건: 처음 보는 사람이 README만 보고 샘플 피처 하나를 끝까지 진행할 수 있다.

### 이후(이 문서의 범위 밖)
- CLT 연동: `implementer` 확장 지점에 Codex 등을 꽂는다. 임시 브랜치 통합, 교차 채점 분배는 CLT 쪽 설계를 따른다.

---

## 10. 하네스 자체의 테스트 전략

- core는 **단위 테스트 필수**. 새 로직은 테스트부터 작성한다(하네스가 약속하는 방식을 자기 자신에게도 적용한다).
- 파일 I/O 테스트는 임시 디렉터리를 쓰고 끝나면 지운다.
- `tests/fixtures/`에는 작고 결정적인 샘플 대상 프로젝트를 둔다(외부 네트워크·설치 불필요하도록 의존성 최소화).
- LLM이 필요한 부분(슬래시 커맨드 프롬프트 품질)은 자동 테스트가 어렵다. 대신 M4의 수동 시연과 `docs/lessons.md` 기록으로 관리한다.
- 모든 마일스톤 종료 시 `npm test`, `npm run lint`, 타입체크가 전부 통과해야 한다.

---

## 11. Claude Code 작업 규칙

1. 작업 시작 전 이 문서 전체와 현재 마일스톤 완료 조건을 확인한다. 마일스톤 순서를 건너뛰지 않는다.
2. 한 번에 한 마일스톤, 마일스톤 안에서는 작은 단위로 **테스트 → 구현 → 커밋**을 반복한다. 커밋 메시지는 `M1: <내용>` 형식.
3. 문서에 없는 결정이 필요하면 임의로 정하지 말고 사용자에게 묻는다. 사소한 구현 세부(변수명, 내부 함수 분리)는 알아서 정한다.
4. 새 의존성 추가, 파일 규격 변경, 상태 머신 변경은 **반드시 사용자 확인 후** 진행하고, 바꾸면 이 문서와 `docs/file-formats.md`를 같이 고친다.
5. "사람만" 명령(approve/reject/unlock/resume)을 AI가 실행할 수 있는 경로(MCP, 슬래시 커맨드 프롬프트)를 만들지 않는다. 이는 이 프로젝트의 안전장치다.
6. 테스트가 실패할 때 테스트를 약화시키거나 삭제해서 통과시키지 않는다. 이유가 있으면 사용자에게 보고한다.
7. 마일스톤 완료 시 사용자에게 보고한다: 완료 조건 충족 여부, 남은 문제, 다음 마일스톤.
8. 사용자는 노트북 없이 PC방·폰·태블릿으로 작업한다. 작업 중단·재개가 잦으므로, 마일스톤 중간에도 **커밋과 푸시를 자주** 하고, 진행 상황을 `docs/progress.md`에 짧게 적어 둔다(어디까지 했고 다음에 뭘 할지 3~5줄).

---

## 12. 열린 결정 (구현 전에 사용자에게 확인)

- ~~저장소 이름과 라이선스~~ → 이름 `harness`, 라이선스는 나중에 결정(LICENSE 파일 없음) **(미결: 라이선스)**
- 하네스 CLI의 npm 패키지명 / 배포 여부(M6 이후) **(미결)**
- ~~`/h-` 접두사~~ → 그대로 사용
- ~~pytest 리포터~~ → pytest 내장 `--junitxml`(JUnit XML) 사용. 대상 프로젝트에 플러그인 설치 불필요
- 피처 테스트 파일 소유 판별 방식이 `tasks.md`의 `test_files:`만으로 충분한지 → 현재 `test_files`만 사용. M4 시연에서 문제가 없으면 확정 **(확인 대기)**

---

## 13. 구현 중 확정된 규격 변경 기록

정식 규격은 `docs/file-formats.md`. 아래는 이 문서의 초기 기준과 달라진 점이다.

- **vitest 리포트**: vitest 5는 `--reporter=json` 결과를 stdout이 아니라 파일로 쓴다. `commands.test`에 `--outputFile=<상대경로>`를 두고 러너가 그 파일을 읽는다(없으면 stdout → `.vitest/json/output.json`).
- **pytest 리포트**: `--junitxml=<상대경로>` 필수. 의존성 없는 최소 XML 파서로 읽는다.
- **harness.yaml**: `verify.timeoutMs`(기본 300000) 추가.
- **state.json**: `blocked`는 `{ reason, resumePhase, at } | null`. `build.completed`(통과한 작업 ID 목록) 추가.
- **Runner 인터페이스**: `scanSource(file, content)` 추가(소스에서 테스트 선언·AC ID 추출), `RunResult`에 `errors`, `exitCode`, `tests[].file` 추가, `run()` 옵션에 `logPath`, `timeoutMs` 추가. 특정 파일만 볼 때도 명령에 덧붙이지 않고 전체 실행 후 결과를 거른다.
- **review.md**: 맨 위 `round: N`(= `verify.reviewRounds + 1`)이 있어야 이번 라운드 리뷰로 인정. 지적은 `- [blocker|major|minor] ...`.
- **테스트 잠금 해시**: CRLF→LF 정규화 후 SHA-256(기기 간 줄바꿈 차이 무시). 해제 시 이전 잠금은 `lock.prev.json`으로 보존.
- **test-change-request.md**: 있으면 `advance`가 blocked로 보낸다. 사람이 `unlock tests`(수용) 또는 파일 삭제 후 `resume`(거절).
- **resume**: build/verify로 돌아갈 때 잠금 불일치·테스트 변경 요청이 남아 있으면 거부. 재개 시 현재 작업 시도 횟수와 리뷰 되돌림 횟수를 0으로.
- **verify 결과**: `done | needs_review | back_to_build | blocked`. 테스트/린트/타입체크/추적 실패도 build로 되돌리며 되돌림 횟수에 포함.
- **`harness test --note`**: 시도별 원인 가설을 `attempts/<T-ID>.md`에 기록(AI가 `.harness/`를 직접 수정하지 않도록).
- **`init --with-claude`**: `.claude/settings.json`의 `permissions.ask`에 approve/reject/unlock/resume 규칙을 병합한다. M7-5부터 `Bash(...)`와 `PowerShell(...)` 양쪽에 같은 규칙을 넣고, `*harness <명령>*`, `*harness.cmd <명령>*`, `*harness.ps1 <명령>*`, `*cli*index.js* <명령>*` 형태를 더했다(`npx --yes`, `npm exec`, `cmd /c`, `bash -c`, 역슬래시·따옴표 경로 포함). 명령 글자 비교라 보안 경계가 아니다: 명령어를 따옴표·변수·스크립트로 감싸면 안 걸리고, 다른 에이전트에는 적용되지 않는다. 공식 문서상 명시적 `ask`는 auto·bypass 모드에서도 확인 창을 띄우고, 비대화형 `-p`에서는 거부된다. 클라우드 세션 적용 여부와 AI-DIARY에서 확인 창 없이 승인된 원인은 미확인.
- **사람 전용 명령 실행 환경 기록**(M7-1): `state.json`의 `approvals.*`와 `history[]`에 선택 필드 `env: { tty, agents }`. `agents`는 감지된 환경변수 이름만(현재 `CLAUDECODE`). 에이전트 변수가 있거나 TTY가 없으면 실행 결과·`status`·`report.md`에 경고. 에이전트 변수 + TTY이면 계속할지 묻는다. 차단이 아니라 흔적 남기기. **경고가 없다고 사람이 승인한 증거는 아니다**(`CLAUDECODE`를 지우고 가짜 TTY로 실행하면 경고 없이 `{tty: true, agents: []}`로 남는다. M7-5에서 재현, 코드는 바꾸지 않음).
- **추가 개발 의존성**: `typescript-eslint`, `@eslint/js`(eslint로 TS를 검사하는 데 필요), `@types/node`(tsc 타입). 런타임 의존성은 7장 목록 그대로.
- **`project.root`**(M7-2): `harness.yaml`의 `project.root`(선택, 기본 `.`). `commands.*`는 그 폴더에서 실행하고, 명령 안의 리포트 경로도 그 폴더 기준(합친 결과가 저장소 안이면 `..` 허용). `tests.dir`·`test_files`·잠금·결과의 `file`·로그·`.harness/`는 저장소 루트 기준. `RunOptions`에 `workdir` 추가. pytest 결과 파일은 `project.root` 안에서만 찾는다. `init --project-root`, 하위 폴더 후보 감지, pytest 기본 명령에 `-o junit_family=xunit1`.
- **수집 오류 안내**(M7-3): JUnit 메시지는 길면 앞+끝을 보존. pytest 오류 요약에 마지막 `E` 줄 포함. 실행 오류의 원인별 안내를 `test`·`advance`의 `issues`(warning, `안내:`)에 추가. 판정은 그대로.
- **design.md 본문 검사**(M7-4, 경고만): 필수 섹션 본문이 비면 경고(코드 블록 속 `##` 무시, `###` 본문 인정, HTML 주석 제외), `tasks.md`의 `files`가 design.md에 언급되지 않으면 경고.
