# 진행 상황

- M0~M3, M5 완료. M6 문서(README, docs/file-formats.md, examples/calculator) 완료.
- M4: 템플릿·설치 완료. **남은 것: 사용자가 Claude Code에서 /h-spec ~ /h-verify 수동 시연 → docs/lessons.md 기록 → 프롬프트 수정.**
- CLI만으로 퀵스타트 흐름(examples/calculator, divide 피처) 끝까지 통과 확인함.
- 미결: 라이선스, npm 배포 여부, test_files만으로 소유 판별이 충분한지(시연 후 확정).
- 다음: GitHub 원격 저장소 연결 후 push, M4 시연.

## M7 (AI-DIARY 적용 이슈 수정, 지시서 harness-fix-plan.md)
- 결정: D1 기록+경고(+에이전트 변수·TTY면 계속할지 확인), D2 env 필드 추가, D3 project.root 추가, D4 stub 명령 안 만듦.
- M7-1 완료: 사람 전용 명령 실행 환경 기록·경고, node 형태 권한 규칙, README 주의.
- M7-2 완료: project.root(하위 폴더 대상), init --project-root·후보 감지, pytest xunit1 기본.
- M7-3 완료: 수집 오류 원인 표시(E 줄, 앞+끝 보존)와 원인별 안내.
- M7-4 완료: design.md 빈 섹션·미언급 파일 경고.
- 남은 확인: AI-DIARY에서 `project.root: backend`로 바꿔 `status`, `check tests`, 잠금 유지 확인(사용자 저장소 필요). 다른 에이전트 변수(Codex 등)는 실제 변수명 확인 후 `AGENT_ENV_VARS`에 추가.
- M7-5(Codex 리뷰 반영): `ask` 패턴 보강(Bash·PowerShell, npx --yes·npm exec·cmd /c·bash -c·역슬래시·따옴표 경로), README·규격 문서 정정. 경고 없는 경로(CLAUDECODE 제거 + 가짜 TTY)는 재현했고 한계로 문서화만 함.
- **Windows 실기 확인(사람, 미완료)**: 연습 피처에서 Claude Code의 PowerShell 도구와 Git Bash 각각으로 `harness approve design`을 시켜 보고, 확인 창이 뜨면 거절. 결과를 여기에 적는다. 클라우드 세션의 `ask` 적용 여부도 같은 방식으로 확인.
- 발견(범위 밖): `unlock tests`가 `tests` 단계에서도 실행되어 red 확인 없이 `tests_review`로 간다(`unlockTests`가 단계를 검사하지 않고, 전이 규칙에 tests→tests_review가 있음).
