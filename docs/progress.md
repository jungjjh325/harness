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
