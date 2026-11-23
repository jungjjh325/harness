import type { Issue } from "./errors.js";

export type ReviewSeverity = "blocker" | "major" | "minor";

export interface ReviewFinding {
  severity: ReviewSeverity;
  text: string;
  line: number;
}

export interface Review {
  round: number | null;
  findings: ReviewFinding[];
}

/**
 * review.md 형식:
 *   round: 1
 *   - [blocker] 내용
 *   - [major] 내용
 *   - [minor] 내용
 */
export function parseReview(text: string, file = "review.md"): { review: Review; issues: Issue[] } {
  const issues: Issue[] = [];
  let round: number | null = null;
  const findings: ReviewFinding[] = [];
  text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .forEach((raw, i) => {
      const line = raw.trim();
      const r = /^round\s*:\s*(\d+)\s*$/i.exec(line);
      if (r) {
        round = Number(r[1]);
        return;
      }
      const f = /^[-*]\s*\[(\w+)\]\s*(.+)$/.exec(line);
      if (!f) return;
      const sev = f[1].toLowerCase();
      if (sev === "blocker" || sev === "major" || sev === "minor") {
        findings.push({ severity: sev, text: f[2].trim(), line: i + 1 });
      } else {
        issues.push({
          severity: "error",
          file,
          line: i + 1,
          message: `알 수 없는 심각도 [${f[1]}] (blocker/major/minor)`,
        });
      }
    });
  if (round === null)
    issues.push({ severity: "error", file, line: 1, message: "'round: N' 줄이 없습니다" });
  return { review: { round, findings }, issues };
}
