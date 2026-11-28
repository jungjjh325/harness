/** 의존성 없는 최소 JUnit XML 파서(pytest --junitxml 출력용) */
export interface JUnitCase {
  classname: string;
  name: string;
  file?: string;
  line?: number;
  outcome: "pass" | "fail" | "error" | "skip";
  message?: string;
}

function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)')/g))
    out[m[1]] = decode(m[3] ?? m[4] ?? "");
  return out;
}

const MAX_MESSAGE = 2000;
const HEAD = 600;

/** 길면 앞부분과 끝부분을 함께 남긴다(pytest traceback의 원인 줄은 끝에 있다) */
export function clipMessage(s: string, max = MAX_MESSAGE): string {
  if (s.length <= max) return s;
  return `${s.slice(0, HEAD)}\n…(중략)…\n${s.slice(-(max - HEAD))}`;
}

export function parseJUnit(xml: string): JUnitCase[] {
  const cases: JUnitCase[] = [];
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  for (const m of xml.matchAll(re)) {
    const a = attrs(m[1]);
    const body = m[3] ?? "";
    let outcome: JUnitCase["outcome"] = "pass";
    let message: string | undefined;
    const child = /<(failure|error|skipped)\b([^>]*?)(\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (child) {
      outcome = child[1] === "failure" ? "fail" : child[1] === "error" ? "error" : "skip";
      const ca = attrs(child[2]);
      message = [ca.message, child[4] ? decode(child[4]) : ""].filter(Boolean).join("\n");
    }
    cases.push({
      classname: a.classname ?? "",
      name: a.name ?? "",
      ...(a.file ? { file: a.file } : {}),
      ...(a.line ? { line: Number(a.line) } : {}),
      outcome,
      ...(message ? { message: clipMessage(message) } : {}),
    });
  }
  return cases;
}
