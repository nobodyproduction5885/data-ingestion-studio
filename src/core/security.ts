import { isPlainObject } from "./canonical";
import type { ValidationIssue } from "./types";

const forbiddenKey =
  /(?:^|[_-])(password|passwd|passphrase|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|session|cookie|private[_-]?key|ssn|social[_-]?security|credit[_-]?card|card[_-]?number|cvv|pin)(?:$|[_-])/i;
const credentialPatterns: Array<[string, RegExp]> = [
  ["private_key", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["github_token", /\bgh[pousr]_[A-Za-z0-9]{20,}\b/],
  ["aws_access_key", /\bAKIA[0-9A-Z]{16}\b/],
  ["bearer_token", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*\b/i],
  ["generic_secret", /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{20,}\b/],
];
const piiPatterns: Array<[string, RegExp]> = [
  ["email_address", /\b[A-Z0-9._%+-]+@(?!example\.(?:com|org|net)\b)[A-Z0-9.-]+\.[A-Z]{2,}\b/i],
  ["us_social_security_number", /\b\d{3}-\d{2}-\d{4}\b/],
  ["payment_card_number", /\b(?:\d[ -]*?){13,19}\b/],
];

function isStructuredSourceUrlPath(path: string): boolean {
  return /^evidence\[\d+\]\.url$/i.test(path) || /^source\.sourceUrl$/i.test(path);
}

export function scanForSensitiveData(value: unknown, basePath = "data"): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  const visit = (current: unknown, path: string): void => {
    if (Array.isArray(current)) {
      current.forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }

    if (isPlainObject(current)) {
      for (const [key, child] of Object.entries(current)) {
        const childPath = `${path}.${key}`;
        if (forbiddenKey.test(key)) {
          issues.push({
            code: "sensitive_field_name",
            severity: "error",
            path: childPath,
            message: `Field “${key}” looks like credentials, authentication data, or restricted personal data.`,
          });
        }
        visit(child, childPath);
      }
      return;
    }

    if (typeof current !== "string") return;
    const stripped = current.replace(/\{\{[^}]+\}\}/g, "");
    for (const [code, pattern] of credentialPatterns) {
      if (pattern.test(stripped)) {
        issues.push({
          code,
          severity: "error",
          path,
          message: "Credential-like content is not permitted in a generic infusion pack.",
        });
      }
    }
    if (!isStructuredSourceUrlPath(path)) {
      for (const [code, pattern] of piiPatterns) {
        if (pattern.test(stripped)) {
          issues.push({
            code,
            severity: "error",
            path,
            message:
              "Personal or payment-related content is outside this application’s generic data-infusion boundary.",
          });
        }
      }
    }
  };

  visit(value, basePath);
  return issues;
}
