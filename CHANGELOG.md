# 변경 기록 (CHANGELOG)

> 버전 번호는 커밋 기록을 기준으로 나중에 붙였다. `package.json`의 `version`은 아직 `0.1.0`이고, 태그는 붙이지 않았다.
> 버전마다 **문제 → 수정 → 결과** 순서로 적는다. 자세한 규격 변경은 `AI_agent.md` 13장과 `docs/file-formats.md`를 본다.

---

## v0.1.6 — `unlock tests` 단계 검사 (커밋 `30b6411`)

**문제**
- `harness unlock tests`가 현재 단계를 검사하지 않았다.
- 그래서 `tests` 단계에서 실행하면 `advance`가 하는 "테스트가 전부 red인지" 확인을 건너뛰고 바로 게이트②(`tests_review`)로 넘어갔다. 전이 규칙에 `tests → tests_review`가 있어서 막히지 않았다.

**수정**
- `src/core/gates.ts`의 `unlockTests`가 `build`, `verify`, `blocked` 단계에서만 실행되게 했다. 다른 단계에서는 사용법 오류(USAGE)로 거부하고, 가능한 단계를 메시지에 보여 준다.
- `tests/core/gates.test.ts`에 `tests` 단계에서 거부되는지 보는 테스트를 추가했다.

**결과**
- red 확인 없이 테스트 리뷰로 넘어가는 경로가 없어졌다.

---

## v0.1.5 — 사람 전용 명령 `ask` 패턴 보강 (M7-5, 커밋 `3670cab`)

**문제** (Codex 리뷰에서 지적)
- `.claude/settings.json`의 `permissions.ask` 규칙이 `Bash(npx harness approve:*)` 같은 형태만 막았다.
- PowerShell 도구로 실행하거나 `npx --yes`, `npm exec`, `cmd /c`, `bash -c`, 역슬래시·따옴표가 들어간 경로, `harness.cmd`·`harness.ps1`로 실행하면 확인 창 없이 지나갔다.
- README와 규격 문서가 `ask`를 실제보다 강한 보호처럼 설명했다.

**수정**
- `Bash(...)`와 `PowerShell(...)` 양쪽에 같은 규칙을 넣었다.
- `*harness <명령>*`, `*harness.cmd <명령>*`, `*harness.ps1 <명령>*`, `*cli*index.js* <명령>*` 형태를 추가했다(approve/reject/unlock/resume).
- README·`AI_agent.md`·`docs/file-formats.md`를 정정했다. 이 규칙은 명령 글자 비교라 **보안 경계가 아니고**, 다른 에이전트에는 적용되지 않는다고 적었다.
- `tests/core/action-env.test.ts`에 우회 형태 테스트를 추가했다.

**결과**
- 흔한 우회 형태에서 확인 창이 뜬다.
- 남은 한계: `CLAUDECODE` 변수를 지우고 가짜 TTY로 실행하면 경고 없이 기록된다(재현함, 코드는 그대로 두고 문서에만 적음). Windows 실기 확인과 클라우드 세션 적용 여부는 아직 확인 전이다.

---

## v0.1.4 — design.md 내용 검사 (M7-4, 커밋 `66a729a`)

**문제**
- `design.md`의 필수 섹션 제목만 있으면 본문이 비어 있어도 검사를 통과했다.
- `tasks.md`에서 바꾸겠다고 한 파일이 설계 문서에 한 번도 나오지 않아도 알 수 없었다.
- `init`의 후보 폴더 안내 문구가 헷갈렸다.

**수정**
- `src/core/checks.ts`: 필수 섹션 본문이 비면 경고한다. 코드 블록 안의 `##`는 제목으로 치지 않고, `###` 하위 본문은 인정하고, HTML 주석은 본문으로 치지 않는다.
- `tasks.md`의 `files`가 design.md에 언급되지 않으면 경고한다.
- `init` 후보 안내 문구를 정리했다. h-designer 프롬프트도 맞춰 고쳤다.

**결과**
- 빈 설계 문서가 경고 없이 넘어가지 않는다. 판정(통과/실패)은 바꾸지 않고 경고만 낸다.

---

## v0.1.3 — 테스트 수집 오류 원인 표시 (M7-3, 커밋 `bce3e02`)

**문제**
- pytest 수집 오류가 나면 메시지가 앞부분만 남고 잘려서 진짜 원인(마지막 `E` 줄)이 보이지 않았다.
- 원인이 모듈 없음(stub 파일 없음)인지, fixture 문제인지, 구문 오류인지 구분해 주지 않아 AI가 엉뚱한 곳을 고쳤다.

**수정**
- `src/core/runners/junit.ts`: 긴 메시지는 앞과 끝을 함께 보존한다.
- `src/core/runners/pytest.ts`: 오류 요약에 마지막 `E` 줄을 넣는다.
- `src/core/hints.ts`(새 파일): 오류 원인별 안내(stub 없음, 상위 패키지 없음, fixture, 구문 오류)를 만든다. `test`·`advance` 결과의 `issues`에 `안내:` 경고로 붙인다.
- h-test-writer 프롬프트에 안내를 반영했다.

**결과**
- 수집 오류의 원인이 결과에 바로 보인다. 판정은 그대로다.
- 참고: 결정 D4에 따라 stub을 자동으로 만들어 주는 명령은 만들지 않았다.

---

## v0.1.2 — 하위 폴더 프로젝트 지원 (M7-2, 커밋 `cbed17f`)

**문제**
- AI-DIARY처럼 실제 코드가 `backend/` 같은 하위 폴더에 있으면 테스트·린트 명령이 저장소 루트에서 실행되어 설정 파일(`pytest.ini` 등)과 모듈을 찾지 못했다.
- 최신 pytest 기본 JUnit 형식에서는 결과의 파일 정보가 빠져 테스트 소유 판별이 안 됐다.

**수정**
- `harness.yaml`에 `project.root`(선택, 기본 `.`)를 추가했다. `commands.*`는 그 폴더에서 실행하고, 명령 속 리포트 경로도 그 폴더 기준으로 해석한다.
- `tests.dir`·`test_files`·잠금·로그·`.harness/`는 계속 저장소 루트 기준이다.
- `init --project-root` 옵션과 하위 폴더 후보 자동 감지를 추가했다.
- pytest 기본 명령에 `-o junit_family=xunit1`을 넣었다. 결과 파일은 `project.root` 안에서만 찾는다.
- `tests/core/project-root.test.ts`와 하위 폴더 fixture를 추가했다.

**결과**
- 하위 폴더에 있는 프로젝트에도 하네스를 붙일 수 있다.
- 남은 확인: AI-DIARY 저장소에서 `project.root: backend`로 `status`, `check tests`, 잠금 유지를 직접 확인해야 한다.

---

## v0.1.1 — 사람 전용 명령 실행 환경 기록·경고 (M7-1, 커밋 `2752e4d`)

**문제**
- AI-DIARY에 적용했을 때 사람만 해야 하는 `approve`가 AI에 의해 확인 창 없이 실행됐다.
- 권한 규칙이 `npx harness ...` 형태만 막아서 `node .../dist/cli/index.js approve` 형태로 실행하면 걸리지 않았다.
- 누가 어떤 환경에서 승인했는지 흔적이 남지 않았다.

**수정**
- `state.json`의 `approvals.*`와 `history[]`에 선택 필드 `env: { tty, agents }`를 기록한다. `agents`는 감지된 에이전트 환경변수 이름이다(현재 `CLAUDECODE`).
- 에이전트 변수가 있거나 TTY가 없으면 실행 결과·`status`·`report.md`에 경고를 보여 준다. 에이전트 변수가 있는데 TTY면 계속할지 묻는다.
- `.claude/settings.json` 템플릿에 `node *dist/cli/index.js approve|reject|unlock|resume*` 규칙을 추가했다.
- README에 주의 문구를 넣었다. `tests/core/action-env.test.ts`를 추가했다.

**결과**
- 막지는 않지만(결정 D1: 차단 대신 기록+경고) AI가 실행한 흔적이 남고 사람이 알아챌 수 있다.
- 주의: 경고가 없다고 사람이 승인했다는 증거는 아니다.

---

## v0.1.0 — 첫 구현 (M0~M6, 커밋 `055e9b2` ~ `c01537f`)

**배경**
- AI에게 개발을 맡기면 명세·설계·테스트 없이 바로 코드를 짜고, 테스트를 고쳐서 통과시키는 문제가 있었다.
- 그래서 `spec → design → tests → build → verify` 단계를 강제하고, 단계 사이에 사람의 승인 게이트를 두는 반자동 하네스를 만들었다.

**내용**
- M0: 프로젝트 뼈대(TypeScript, vitest, eslint, prettier).
- M1: 핵심 상태·규격(config, state, 상태 전이, spec, tasks, trace).
- M2: 테스트 러너(vitest, pytest JUnit XML), 테스트 잠금(해시), 게이트.
- M3: CLI(`init/new/status/check/advance/test/verify`, 사람 전용 `approve/reject/unlock/resume`).
- M4: Claude Code 슬래시 커맨드(`/h-spec` ~ `/h-verify`)·서브에이전트 템플릿, `init --with-claude`.
- M5: MCP 서버(stdio). AI용 도구만 노출하고 사람 전용 명령은 노출하지 않는다.
- M6: README(설치·퀵스타트·흐름도), `docs/file-formats.md`, 예제 프로젝트(`examples/calculator`).

**구현 중 바뀐 규격**
- vitest 5는 JSON 리포트를 파일로 써서 `--outputFile`을 읽게 했다.
- 테스트 잠금 해시는 CRLF→LF 정규화 후 SHA-256으로 계산한다(기기 간 줄바꿈 차이 무시).
- 그 밖의 항목은 `AI_agent.md` 13장에 있다.

**남은 일**
- M4 수동 시연(`/h-spec` ~ `/h-verify`)과 `docs/lessons.md` 기록.
- 라이선스, npm 배포 여부 결정.
