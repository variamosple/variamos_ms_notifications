import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Static safety guard against logging sensitive data. Scans production source
 * files (excluding tests) for patterns that would serialize raw HTTP requests,
 * raw Error objects, credentials, headers, cookies, or tokens into logs.
 */
const srcDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

interface ForbiddenPattern {
  pattern: RegExp;
  reason: string;
}

const FORBIDDEN_PATTERNS: readonly ForbiddenPattern[] = [
  {
    pattern:
      /(?:logger|Logger|console)\.\w+\(\s*(?:request|req|credentials)\s*[,)]/,
    reason: "logs a raw request or credentials object",
  },
  {
    pattern: /(?:logger|Logger|console)\.\w+\(\s*(?:error|err|e)\s*[,)]/,
    reason: "logs a raw error object instead of a safe summary message",
  },
  {
    pattern: /(?:logger|Logger|console)\.\w+\(\s*`[^`]*\$\{(?:error|err|e)\}/,
    reason: "interpolates a raw error object directly into a log line",
  },
  {
    pattern:
      /(?:logger|Logger|console)\.\w+\([^)]*(?:authorization|cookie|x-internal-token|handshake\.auth)/i,
    reason:
      "logs an authorization header, cookie, internal token, or socket auth payload",
  },
  {
    pattern: /JSON\.stringify\(\s*(?:req|request|headers|token)\b/,
    reason: "serializes a raw request, header map, or token",
  },
  {
    pattern: /token\.substring\(/,
    reason: "writes part of a token",
  },
];

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(fullPath);
    const isSource =
      entry.name.endsWith(".ts") && !/\.(spec|test)\.ts$/.test(entry.name);
    return isSource ? [fullPath] : [];
  });
}

describe("sensitive data in logs", () => {
  it("finds production source files to scan", () => {
    expect(sourceFiles(srcDir).length).toBeGreaterThan(30);
  });

  it.each(FORBIDDEN_PATTERNS)("no source file $reason", ({ pattern }) => {
    const offenders = sourceFiles(srcDir).flatMap((file) =>
      fs
        .readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) =>
          pattern.test(line)
            ? [`${path.relative(srcDir, file)}:${index + 1}: ${line.trim()}`]
            : [],
        ),
    );

    expect(offenders).toEqual([]);
  });
});
