import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FORBIDDEN: RegExp[] = [
  /\.(setValue|applyEdits|pushEditOperations|executeEdits|setModel|trigger|setSelection|setPosition|focus|send)\s*\(/,
  /dispatchEvent|execCommand|appendChild|insertBefore|innerHTML\s*=|\.append\(|\.prepend\(/,
];

/** Blank out comments (keeping newlines so line numbers stay correct). */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/.*$/gm, "");
}

export function scan(src: string): { line: number; text: string }[] {
  const hits: { line: number; text: string }[] = [];
  stripComments(src)
    .split("\n")
    .forEach((text, i) => {
      if (FORBIDDEN.some((re) => re.test(text))) hits.push({ line: i + 1, text: text.trim() });
    });
  return hits;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("read-only guard", () => {
  it("scanner detects a mutating call (self-test)", () => {
    expect(scan("m.setValue('x')").length).toBe(1);
    expect(scan("// m.setValue('x')\n/* el.appendChild(x) */").length).toBe(0);
  });

  for (const dir of ["src/page", "src/content"]) {
    it(`${dir} contains no editor/DOM mutation calls`, () => {
      const offenders = walk(dir).flatMap((f) =>
        scan(readFileSync(f, "utf8")).map((h) => `${f}:${h.line}: ${h.text}`),
      );
      expect(offenders).toEqual([]);
    });
  }
});
