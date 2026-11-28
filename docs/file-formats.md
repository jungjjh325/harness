# 파일 규격 (정식)

> 하네스가 읽고 쓰는 모든 파일의 규격. 결정적 검증은 전부 이 규격을 기준으로 한다.
> 모든 경로는 **대상 프로젝트 루트 기준 상대경로(POSIX `/`)**, 줄바꿈은 **LF**.

## 디렉터리

```
<대상 프로젝트>/
├─ harness.yaml
├─ .gitignore                    # init이 `.harness/tmp/` 한 줄을 추가
├─ .harness/
│  ├─ index.json
│  ├─ tmp/                       # 러너 리포트(JSON/XML). 커밋하지 않음
│  └─ features/<F-NNN-slug>/
│     ├─ request.md              # 원문 요구사항 (core 작성)
│     ├─ questions.md            # 질문/답변 (AI 작성 또는 harness_record_questions)
│     ├─ spec.md                 # AI 작성, core 검증
│     ├─ design.md, tasks.md     # AI 작성, core 검증
│     ├─ design.feedback.md      # reject design 사유 (core 작성)
│     ├─ tests.feedback.md       # reject/unlock tests 사유 (core 작성)
│     ├─ state.json              # core 전용
│     ├─ lock.json               # approve tests 시 core 작성
│     ├─ lock.prev.json          # unlock 시 이전 잠금 보존
│     ├─ runs/                   # tests-red.log, verify-*.log
│     ├─ attempts/               # <T-ID>-a<N>.log, <T-ID>.md(시도 요약)
│     ├─ test-change-request.md  # 구현자가 테스트 변경을 요청할 때
│     ├─ review.md               # h-reviewer 작성
│     └─ report.md               # verify 시 core 작성
└─ .claude/                      # init --with-claude
   ├─ commands/h-*.md
   ├─ agents/h-*.md
   └─ settings.json              # permissions.ask에 사람 전용 명령 규칙 병합(Bash·PowerShell, 보안 경계 아님)
```

## harness.yaml

```yaml
version: 1
project:
  name: my-project
  root: "."                       # 선택. commands.*를 실행할 폴더(저장소 루트 기준, 기본 ".")
runner: vitest                    # vitest | pytest
commands:                         # 하네스가 실행하는 명령은 이것뿐
  test: "npx vitest run --reporter=json --outputFile=.harness/tmp/vitest.json"
  lint: "npx eslint ."            # 선택, ""이면 건너뜀
  typecheck: "npx tsc --noEmit"   # 선택
  coverage: ""                    # 선택
tests:
  dir: "tests"
  coverageThreshold: 0            # 0이면 검사 안 함 (미달 시 경고)
build:
  maxAttempts: 3
verify:
  maxReviewRounds: 2
  timeoutMs: 300000               # 명령 하나의 타임아웃(기본 5분)
implementer: claude-code
```

러너별 `commands.test` 요구사항:

| runner | 요구사항 | 기본값 |
|---|---|---|
| vitest | `--reporter=json`. 리포트 위치는 `--outputFile=<상대경로>`에서 읽는다(vitest 5+는 JSON을 stdout이 아니라 파일로 쓴다). 없으면 stdout → `.vitest/json/output.json` 순으로 찾는다. | `npx vitest run --reporter=json --outputFile=.harness/tmp/vitest.json` |
| pytest | `--junitxml=<상대경로>` 필수(pytest 내장 기능, 플러그인 설치 불필요). | `python3 -m pytest -q -p no:cacheprovider -o junit_family=xunit1 --junitxml=.harness/tmp/junit.xml` |

### project.root (하위 폴더 대상)

저장소 안의 하위 폴더(예: `backend/`)가 실제 프로젝트일 때 쓴다.

```yaml
project:
  name: ai-diary
  root: backend
commands:
  test: "python3 -m pytest -q -p no:cacheprovider -o junit_family=xunit1 --junitxml=../.harness/tmp/junit.xml"
tests:
  dir: backend/tests   # 저장소 루트 기준
```

| 항목 | 기준 |
|---|---|
| `commands.*` 실행 위치 | `project.root` |
| 명령 안의 `--junitxml`, `--outputFile` | `project.root` (합친 결과가 저장소 안이면 `..` 허용) |
| `tests.dir`, `test_files`, `files`, 잠금, 추적, 결과의 `file` | 저장소 루트 |
| 실행 로그, `.harness/` | 저장소 루트 |

- 절대경로, 저장소 밖, 없는 폴더는 줄 번호가 있는 오류.
- `project.root` 안에 `.harness/`나 `harness.yaml`이 있으면 오류(`findRoot`가 그 폴더를 저장소 루트로 오인한다).
- pytest: JUnit의 `file`/`classname`은 **pytest rootdir 기준**이다. 하네스는 결과 파일을 `project.root` 안에서만 찾고 `project.root/`를 앞에 붙인다. 못 찾으면 오류("pytest rootdir가 project.root와 다른지 확인하세요") — `project.root`에 `pytest.ini`(또는 `pyproject.toml`의 `[tool.pytest.ini_options]`)를 두거나 명령에 `--rootdir=.`를 준다.
- `harness init`은 루트와 바로 아래 폴더에서 스택 근거 파일을 찾는다. 후보가 둘 이상이면 대화형에서는 고르게 하고, `--yes`면 루트를 쓰고 다른 후보를 출력한다. TTY가 아니고 `--yes`도 없으면 후보를 보여 주고 중단한다. `--project-root <dir>`로 직접 지정할 수 있다.
- 새 pytest 기본 명령에는 `-o junit_family=xunit1`(결과에 `file` 속성 포함)이 들어간다.

- 실행 오류(수집 실패 등) 요약: pytest는 첫 줄에 traceback의 마지막 `E   ...` 줄(실제 원인)을 붙여 보여 준다. JUnit 메시지가 2000자를 넘으면 앞부분과 끝부분을 함께 남긴다. 저장소 절대경로는 지운다.
- 원인별 안내(`issues`, severity `warning`, `안내:`로 시작): `harness test`·`advance`에서 실행 오류가 나면 붙는다. 판정은 그대로(error, advance 거부).

  | 원인 | 안내 |
  |---|---|
  | `ModuleNotFoundError`, 모듈이 `tasks.md`의 `files`와 대응 | design.md 인터페이스대로 빈 stub(`raise NotImplementedError`) 작성 |
  | `ModuleNotFoundError`, 대응 없음 | 패키지 설치, `pythonpath` / `project.root` 확인 |
  | `ImportError: cannot import name` | 해당 모듈에 그 이름의 stub 추가 |
  | `failed on setup` | fixture에서 난 예외. 호출을 테스트 함수 안으로 |
  | `SyntaxError` | 표시된 파일의 구문 수정 |
  | vitest `Cannot find module` / `Failed to resolve import` | 빈 stub(`throw new Error("not implemented")`) 작성 |

- 하네스는 이 문자열을 **그대로** 쉘로 실행한다. 다른 문자열(파일 목록 등)을 이어 붙이지 않는다. 특정 파일만 보고 싶을 때는 전체를 실행한 뒤 결과를 걸러낸다.
- 오류는 줄 번호와 함께 보고한다.

## index.json

```json
{ "version": 1, "nextSeq": 2, "active": "F-001-user-login",
  "features": [{ "id": "F-001-user-login", "title": "user login", "createdAt": "..." }] }
```

- 피처는 한 번에 하나만 `active`. active 피처가 `done`이어야 `new`가 가능하다.
- 슬러그는 요구사항의 영문/숫자에서 만들고, 없으면 `feature`(`--slug`로 지정 가능).

## state.json

```json
{
  "featureId": "F-001-user-login",
  "phase": "build",
  "blocked": null,
  "approvals": {
    "design": { "at": "...", "by": "user", "env": { "tty": false, "agents": ["CLAUDECODE"] } },
    "tests": { "at": "...", "by": "user" }
  },
  "build": { "currentTask": "T-002", "attempts": { "T-001": 2, "T-002": 0 }, "completed": ["T-001"] },
  "verify": { "reviewRounds": 0 },
  "history": [{ "at": "...", "from": "tests_review", "to": "build", "actor": "user", "note": "approve tests (테스트 잠금)", "env": { "tty": true, "agents": [] } }]
}
```

- `env`(선택): 사람 전용 명령(approve/reject/unlock/resume)이 실행된 환경. `approvals.*`와 해당 `history` 항목에 남는다. 없는 기존 파일도 그대로 읽힌다.
  - `tty`: 표준 입력이 터미널이었는지.
  - `agents`: 감지된 에이전트 환경변수 **이름**(값은 저장하지 않음). 현재 목록은 `CLAUDECODE`뿐(`src/core/state.ts`의 `AGENT_ENV_VARS`).
  - `agents`가 비어 있지 않거나 `tty`가 `false`면 실행 결과·`status`(`warnings`)·`report.md`에 경고. `unlock`으로 `approvals.tests`가 지워져도 `history`에 남아 경고가 계속 보인다.
  - 차단 장치가 아니라 기록이다. `agents`가 있고 TTY이면 CLI가 계속할지 한 번 묻는다(거절 시 종료 코드 1).
  - 경고가 없다고 사람이 실행했다는 증거는 아니다. 환경변수를 지우고 가짜 TTY로 실행하면 `{ "tty": true, "agents": [] }`로 남는다.

- `phase`: `new | spec | design | design_review | tests | tests_review | build | verify | done | blocked`
- `blocked`: `phase`가 `blocked`일 때만 `{ "reason": "...", "resumePhase": "<단계>", "at": "..." }`, 아니면 `null`.
- 손상/스키마 위반이면 오류로 중단(자동 복구 없음). 쓰기는 임시 파일 → rename(원자적).

### 전이 규칙 (`src/core/transitions.ts`)

| from | to | 누가 | 명령 |
|---|---|---|---|
| new | spec | 누구나 | new |
| spec | design | 누구나 | advance (spec 검증 통과) |
| design | design_review | 누구나 | advance (design/tasks/추적 검증 통과) |
| design_review | tests / design | **사람** | approve design / reject design |
| tests | tests_review | 누구나 | advance (추적 검증 + 실행 오류 없음) |
| tests_review | build / tests | **사람** | approve tests(잠금) / reject tests |
| build | verify | 누구나 | advance (모든 작업 완료 + 잠금 일치) |
| verify | done / build | 누구나 | verify |
| build, verify, blocked | tests_review | **사람** | unlock tests |
| (done 제외) 아무 단계 | blocked | 누구나 | 잠금 위반, maxAttempts, 리뷰 되돌림 초과, 테스트 변경 요청 |
| blocked | resumePhase | **사람** | resume (사유가 해소되어야 함) |

- `resume`은 build/verify로 돌아갈 때 잠금 불일치나 `test-change-request.md`가 남아 있으면 거부한다.
- `resume`은 현재 작업의 시도 횟수와 리뷰 되돌림 횟수를 0으로 되돌린다(사람이 확인했으므로 새 예산).

## spec.md

```markdown
# <피처 제목>

## 배경/목표
...

## 범위 밖 (Non-goals)
- ...                # 최소 1개

## 완료 조건
### AC-001: <한 줄 제목>
- Given: ...
- When: ...
- Then: ...
```

검사(오류는 줄 번호 포함): 제목 `#`, `## 범위 밖`(또는 `Non-goals`) 섹션과 항목 1개 이상, `## 완료 조건`(또는 `Acceptance Criteria`) 섹션과 AC 1개 이상, `### AC-NNN: 제목` 형식, AC마다 Given/When/Then 각 한 번·이 순서·비어 있지 않음, AC ID 중복 금지.
AC ID는 바꾸지 않고, 삭제한 번호는 재사용하지 않는다(현재는 작성 규칙으로만 강제).

## design.md

필수 `## ` 섹션: 구조, 모듈, 인터페이스, 데이터 모델, 에러 처리, 의존성. 검사는 모두 **경고**(`check design` 종료 코드 0, `approve design` 가능).

- 섹션이 없으면 경고.
- 섹션 본문이 비어 있으면 경고(헤딩 줄 번호 포함). 본문 = 다음 `## ` 전까지에서 빈 줄, 제목 줄, HTML 주석을 뺀 줄. `### ` 하위 섹션의 본문은 상위 섹션 본문으로 인정. "해당 없음" 한 줄이면 통과.
- 코드 블록(```` ``` ````, `~~~`) 안의 `## `는 헤딩으로 보지 않는다(블록은 본문).
- `tasks.md`의 `files` 경로가 design.md 어디에도 없으면 경고(전체 경로 또는 파일 이름이 언급되면 통과).

## tasks.md

```markdown
test_files:
  - tests/auth/login.test.ts

## T-001: <작업 제목>
- covers: AC-001, AC-002
- files: src/auth/login.ts
- done_when: 위 AC의 테스트가 통과한다
```

검사: `test_files:`가 맨 위에 1개 이상(프로젝트 안 상대경로, `tests.dir` 밖이면 경고), `## T-NNN: 제목`, 작업마다 covers/files/done_when 필수, covers는 `AC-NNN` 목록, 파일 4개 이상이면 경고.
**피처 테스트 파일의 소유는 `test_files`로 판별**하고, 잠금은 이 목록을 대상으로 한다.

## AC ↔ 테스트 추적

테스트 이름 또는 **바로 위 연속 주석**에 AC ID가 있어야 한다.

| runner | 인식하는 형태 |
|---|---|
| vitest | `it("AC-001: ...")`, `test(...)`, 바로 위 `// AC-001` (describe 이름은 보지 않음) |
| pytest | 함수 이름 `test_ac_001_...`/`test_ac001_...`, 바로 위 `# AC-001`(데코레이터는 건너뜀), 첫 줄 docstring |

매트릭스 규칙: 작업 없는 AC·없는 AC를 가리키는 작업 = 오류, (tests 이후) 테스트 없는 AC = 오류, 없는 AC를 가리키는 테스트 = 오류, AC ID 없는 테스트 = 경고. verify에서는 실행 결과에 AC의 테스트가 실제로 나타났는지도 확인한다.

## lock.json

```json
{ "version": 1, "approvedAt": "...", "algorithm": "sha256",
  "files": { "tests/auth/login.test.ts": "<sha256 hex>" } }
```

- 해시는 CRLF를 LF로 바꾼 뒤 계산한다(Windows PC방 ↔ 다른 기기 간 줄바꿈 차이로 오탐하지 않도록).
- build 단계의 `harness test` 시작·끝, `advance`, `verify`, `resume`에서 검증한다. 불일치 시 `blocked`.

## "red 확인" 판정

| 러너 결과 | 판정 |
|---|---|
| 테스트가 실패(fail) | 정상(red) |
| 테스트가 이미 통과(pass) | **경고** (무의미한 테스트이거나 구현이 이미 있음) |
| 구문 오류·import 실패·수집 실패·타임아웃·리포트 없음 | **오류**(실패가 아님). advance 불가 |

## build 단계의 작업 판정

`harness test [--task T-ID]`는 전체 테스트를 실행하고, 그 작업의 `covers` AC를 가진 테스트만 골라 **전부 pass이고 1개 이상**이면 통과로 기록한다.
시도마다 `attempts/<T-ID>-a<N>.log`(원본 로그)와 `attempts/<T-ID>.md`(요약, `--note` 가설 포함)를 남긴다.
시도 수가 `build.maxAttempts`에 도달하면 `blocked`.

## review.md

```markdown
round: 1

# 교차 리뷰

- [blocker] src/a.ts:10 ... 근거: AC-002
- [major] ...
- [minor] ...
```

- `round`는 `state.verify.reviewRounds + 1`과 같아야 이번 라운드 리뷰로 인정된다(옛 리뷰 재사용 방지).
- 심각도는 `blocker | major | minor`만.

## verify 결과(`outcome`)

| outcome | 조건 | 다음 단계 |
|---|---|---|
| blocked | 잠금 불일치, 또는 되돌림 횟수 > `maxReviewRounds` | blocked |
| back_to_build | 테스트/린트/타입체크/추적 실패, 또는 리뷰 blocker (되돌림 +1) | build |
| needs_review | 기계 검사는 통과, 이번 라운드 review.md 없음 | verify 유지 |
| done | 기계 검사 통과 + 이번 라운드 리뷰에 blocker 없음 | done |

커버리지 미달은 경고만. 결과는 매번 `report.md`로 쓴다.

## questions.md

```markdown
# 질문과 답변

## 라운드 1 — <ISO 시각>

1. <질문>
   - 선택지: A / B
   - 답변: <답>
```

## test-change-request.md

구현자가 잠긴 테스트가 틀렸다고 판단할 때만 쓴다. 이 파일이 있으면 `advance`가 `blocked`로 보내고, 사람이 `unlock tests`(수용) 또는 파일 삭제 후 `resume`(거절)한다.

## Runner 인터페이스 (`src/core/runners/types.ts`)

```ts
interface RunResult {
  status: "pass" | "fail" | "error";
  tests: { id: string; file: string; name: string; acIds: string[]; status: "pass" | "fail" | "skip"; message?: string }[];
  rawLogPath: string;   // 상대경로
  errors: string[];     // error일 때 사유
  exitCode: number | null;
}
interface Runner {
  readonly name: string;
  run(opts: { cwd: string; files?: string[]; logPath: string; timeoutMs?: number }): Promise<RunResult>;
  scanSource(file: string, content: string): DeclaredTest[];   // 소스에서 테스트 선언·AC ID 추출
}
```

새 스택은 `Runner`를 구현하고 `src/core/runners/index.ts` 레지스트리와 `config.ts`의 `RUNNER_NAMES`에 추가한다.

## CLI 종료 코드

`0` 성공 · `1` 검증 실패(사용자/AI 조치 필요) · `2` 사용 오류 · `3` 내부 오류. 모든 명령은 `--json` 지원.
