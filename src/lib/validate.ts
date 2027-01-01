import { z } from "zod";

/**
 * npm package-name rules (new packages):
 * - length 1..214
 * - lowercase, URL-safe: letters, digits, hyphen, underscore, dot, tilde
 * - optional scope: @scope/name
 * - cannot start with `.` or `_`
 * - cannot contain whitespace or path/URL characters
 */
const NPM_NAME_PART = "[a-z0-9-~][a-z0-9-._~]*";
const NPM_SCOPE = "@[a-z0-9-~][a-z0-9-._~]*";
const NPM_NAME_RE = new RegExp(`^(?:${NPM_SCOPE}/)?${NPM_NAME_PART}$`);

const RESERVED_NAMES = new Set(["node_modules", "favicon.ico"]);

export const PackageNameSchema = z
  .string()
  .trim()
  .min(1, "package name is required")
  .max(214, "package name longer than 214 chars")
  .refine((v) => !/\s/.test(v), "package name cannot contain whitespace")
  .refine((v) => NPM_NAME_RE.test(v), "not a valid npm package name")
  .refine(
    (v) => !RESERVED_NAMES.has(v.replace(/@[^/]+\//, "")),
    "reserved npm name",
  );

export const VersionRangeSchema = z
  .string()
  .trim()
  .min(1)
  .max(256)
  // Reject anything that looks like a protocol/URL/path — only semver-ish
  // ranges, dist-tags and `*` are accepted. This is what makes it impossible
  // to smuggle a URL into the registry client.
  .refine((v) => !v.includes(":"), "version range must be a semver range or dist-tag")
  .refine((v) => !v.includes("//"), "version range must be a semver range or dist-tag")
  .refine(
    (v) => /^[A-Za-z0-9.^~><=*+ ,\-_|]+$/.test(v),
    "version range must be a semver range or dist-tag (e.g. 1.2.3, ^1.0.0, latest, *)",
  );

export const AnalyzeRequestSchema = z.object({
  package_name: PackageNameSchema,
  version: VersionRangeSchema.optional(),
});

export const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(320)
  .email("enter a valid email address");

/** Parse a `name@range` string into its parts. Returns null if malformed. */
export function parseNameAtVersion(
  input: string,
): { name: string; version?: string } | null {
  const trimmed = input.trim();
  if (trimmed.startsWith("@")) {
    // scoped: @scope/name or @scope/name@range
    const slash = trimmed.indexOf("/");
    if (slash === -1) return null;
    const rest = trimmed.slice(slash + 1);
    const at = rest.indexOf("@");
    const name = at === -1 ? trimmed : trimmed.slice(0, slash + 1 + at);
    const version = at === -1 ? undefined : rest.slice(at + 1);
    return finish(name, version);
  }
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return finish(trimmed, undefined);
  return finish(trimmed.slice(0, at), trimmed.slice(at + 1));
}

function finish(
  name: string,
  version: string | undefined,
): { name: string; version?: string } | null {
  const nameResult = PackageNameSchema.safeParse(name);
  if (!nameResult.success) return null;
  if (version === undefined || version === "") return { name: nameResult.data };
  const versionResult = VersionRangeSchema.safeParse(version);
  if (!versionResult.success) return null;
  return { name: nameResult.data, version: versionResult.data };
}

export function firstZodError(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "invalid input";
}
