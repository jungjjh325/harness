import type { Issue } from "./errors.js";

/*
 * 테스트 실행 오류(수집 실패 등)의 원인별 안내. 판정은 바꾸지 않는다(오류는 계속 오류).
 * 입력은 러너가 만든 오류 요약 문자열과 tasks.md의 files 목록.
 */

const PY_STUB = "`raise NotImplementedError`";
const TS_STUB = '`throw new Error("not implemented")`';

/** 모듈 이름(app.services.diary)이 tasks.md의 files 중 하나와 대응하면 그 파일을 돌려준다 */
export function matchModuleToFiles(mod: string, files: string[]): string | null {
  const modPath = mod.replace(/\./g, "/");
  for (const f of files) {
    const noExt = f.replace(/\.py$/, "").replace(/\/__init__$/, "");
    if (noExt === modPath || noExt.endsWith(`/${modPath}`)) return f;
    // 상위 패키지가 통째로 없는 경우(No module named 'app' ← app/services/diary.py)
    if (noExt.startsWith(`${modPath}/`) || noExt.includes(`/${modPath}/`)) return f;
  }
  return null;
}

/** 상대 import 경로(../src/calc)가 files 중 하나와 대응하면 그 파일 */
function matchImportToFiles(spec: string, files: string[]): string | null {
  const tail = spec.replace(/^(\.\.?\/)+/, "").replace(/\.(ts|js|mjs|cjs|tsx|jsx)$/, "");
  if (!tail) return null;
  return (
    files.find((f) => {
      const noExt = f.replace(/\.(ts|js|mjs|cjs|tsx|jsx)$/, "");
      return noExt === tail || noExt.endsWith(`/${tail}`);
    }) ?? null
  );
}

export function errorHints(errors: string[], implFiles: string[]): Issue[] {
  const out: Issue[] = [];
  const add = (message: string, file?: string) => {
    if (!out.some((i) => i.message === `안내: ${message}`))
      out.push({ severity: "warning", ...(file ? { file } : {}), message: `안내: ${message}` });
  };
  for (const e of errors) {
    let m: RegExpExecArray | null;
    if ((m = /ModuleNotFoundError: No module named '([^']+)'/.exec(e))) {
      const f = matchModuleToFiles(m[1], implFiles);
      if (f)
        add(
          `'${m[1]}' 모듈이 아직 없습니다. design.md의 인터페이스대로 빈 stub(${PY_STUB})을 만드세요`,
          f,
        );
      else
        add(
          `'${m[1]}' 모듈을 찾지 못했습니다. 패키지 설치 여부와 pythonpath / project.root 설정을 확인하세요`,
        );
    } else if ((m = /ImportError: cannot import name '([^']+)' from '([^']+)'/.exec(e))) {
      add(`'${m[2]}' 모듈에 '${m[1]}' 이름의 stub을 추가하세요(${PY_STUB})`);
    } else if (/failed on setup/.test(e)) {
      add(
        "fixture에서 난 예외입니다(실패가 아니라 error로 잡힘). NotImplementedError를 낼 수 있는 호출은 fixture가 아니라 테스트 함수 안에서 하세요",
      );
    } else if (/SyntaxError/.test(e)) {
      add("구문 오류입니다. 표시된 파일의 구문을 고치세요");
    } else if (
      (m = /Cannot find module '([^']+)'/.exec(e)) ||
      (m = /Failed to resolve import "([^"]+)"/.exec(e))
    ) {
      const f = matchImportToFiles(m[1], implFiles);
      add(
        `import 대상 '${m[1]}'이(가) 없습니다. design.md의 인터페이스대로 빈 stub(${TS_STUB})을 만드세요`,
        f ?? undefined,
      );
    } else if ((m = /Cannot find package '([^']+)'/.exec(e))) {
      add(`패키지 '${m[1]}'을(를) 찾지 못했습니다. 설치 여부를 확인하세요`);
    }
  }
  return out;
}
