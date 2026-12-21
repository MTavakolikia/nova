import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id password hashing (OWASP-recommended parameters: m=19 MiB, t=2, p=1
 * for interactive logins). Salt is auto-generated per hash by @node-rs/argon2
 * and embedded in the PHC string.
 */
const ARGON2_OPTS = {
  // @node-rs/argon2 defaults to Argon2id (verified in its typings); we pin
  // memory/time/parallelism to OWASP interactive-login recommendations.
  memoryCost: 19456, // KiB (19 MiB)
  timeCost: 2,
  parallelism: 1,
};

export async function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTS);
}

export async function verifyPassword(hashStr: string, password: string): Promise<boolean> {
  try {
    return await verify(hashStr, password);
  } catch {
    return false;
  }
}

export function passwordStrengthIssues(password: string): string[] {
  const issues: string[] = [];
  if (password.length < 10) issues.push("Password must be at least 10 characters");
  if (password.length > 128) issues.push("Password must be at most 128 characters");
  if (!/[a-z]/.test(password)) issues.push("Password must contain a lowercase letter");
  if (!/[A-Z]/.test(password)) issues.push("Password must contain an uppercase letter");
  if (!/[0-9]/.test(password)) issues.push("Password must contain a digit");
  if (/^(password|123456|qwerty|letmein)/i.test(password)) issues.push("Password is too common");
  return issues;
}
