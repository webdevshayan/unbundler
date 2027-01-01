/**
 * Compact semver-range matcher (subset of node-semver) for resolving the
 * version a user asked for. The registry endpoint resolves exact versions and
 * dist-tags but NOT ranges ("^1.2.3"), and we never run `npm install`, so we
 * resolve ranges ourselves against the packument's version list.
 *
 * Supported: exact ("1.2.3"), caret ("^1.2.3"), tilde ("~1.2.3"), x-ranges
 * ("1.x", "1.2.x", "1", "*"), comparison ops (">=1.2.3", "<2.0.0", "=1.2.3"),
 * hyphen ranges ("1.2.3 - 2.0.0"), OR ("^1 || ^2"), and dist-tag names are
 * handled by the caller.
 *
 * Prerelease honesty: prerelease versions never satisfy a range (except exact
 * string equality) — this matches npm's default "stable only" behavior.
 */

const VERSION_RE =
  /^v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | null;
}

export function parseVersion(input: string): ParsedVersion | null {
  const match = VERSION_RE.exec(input.trim());
  if (!match) return null;
  const [, rawMajor = "", rawMinor = "", rawPatch = "", pre = ""] = match;
  const major = Number(rawMajor);
  const minor = rawMinor === "" ? 0 : Number(rawMinor);
  const patch = rawPatch === "" ? 0 : Number(rawPatch);
  if (Number.isNaN(major) || Number.isNaN(minor) || Number.isNaN(patch)) return null;
  return { major, minor, patch, prerelease: pre === "" ? null : pre };
}

function cmpVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  // prerelease sorts BEFORE release
  if (a.prerelease === null && b.prerelease === null) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  return a.prerelease < b.prerelease ? -1 : a.prerelease > b.prerelease ? 1 : 0;
}

type Op = ">=" | ">" | "<=" | "<" | "=";

interface Comparator {
  op: Op;
  version: ParsedVersion;
}

function satisfiesComparator(version: ParsedVersion, comparator: Comparator): boolean {
  if (version.prerelease !== null && comparator.version.prerelease === null) {
    // prerelease of a version only satisfies a lower bound comparator for the
    // exact same [maj,min,pat] — simplification: exclude outright except "=".
    if (comparator.op !== "=") return false;
  }
  const c = cmpVersions(version, comparator.version);
  switch (comparator.op) {
    case ">=": return c >= 0;
    case ">": return c > 0;
    case "<=": return c <= 0;
    case "<": return c < 0;
    case "=": return version.prerelease === comparator.version.prerelease && c === 0;
  }
}

function caretBounds(raw: string): Comparator[] {
  const v = parseVersion(raw);
  if (!v) return [];
  let lower = v;
  let upper: ParsedVersion;
  if (v.major > 0) {
    upper = { major: v.major + 1, minor: 0, patch: 0, prerelease: null };
  } else if (v.minor > 0) {
    upper = { major: 0, minor: v.minor + 1, patch: 0, prerelease: null };
  } else {
    upper = { major: 0, minor: 0, patch: v.patch + 1, prerelease: null };
  }
  return [
    { op: ">=", version: lower },
    { op: "<", version: upper },
  ];
}

function tildeBounds(raw: string): Comparator[] {
  const v = parseVersion(raw);
  if (!v) return [];
  const upper =
    v.major === 0 && v.minor === 0
      ? { major: 0, minor: 0, patch: v.patch + 1, prerelease: null }
      : { major: v.major, minor: v.minor + 1, patch: 0, prerelease: null };
  return [
    { op: ">=", version: v },
    { op: "<", version: upper },
  ];
}

function xRangeBounds(raw: string): Comparator[] | null {
  const match = VERSION_RE.exec(raw.trim());
  if (!match) return null;
  const [, rawMajor = "", rawMinor = "", rawPatch = ""] = match;
  const isX = (s: string | undefined) => s === undefined || s === "x" || s === "X" || s === "*";
  const majorX = isX(rawMajor);
  const minorX = isX(rawMinor);
  const patchX = isX(rawPatch);
  const major = Number(rawMajor);
  const minor = Number(rawMinor);
  const patch = Number(rawPatch);
  if (majorX) return []; // matches everything: empty comparator set = true
  if (minorX) {
    return [
      { op: ">=", version: { major, minor: 0, patch: 0, prerelease: null } },
      { op: "<", version: { major: major + 1, minor: 0, patch: 0, prerelease: null } },
    ];
  }
  if (patchX) {
    return [
      { op: ">=", version: { major, minor, patch: 0, prerelease: null } },
      { op: "<", version: { major, minor: minor + 1, patch: 0, prerelease: null } },
    ];
  }
  return [{ op: "=", version: { major, minor, patch, prerelease: match[4] ?? null } }];
}

function parseComparatorSet(set: string): Comparator[] | "invalid" {
  const trimmed = set.trim();
  if (trimmed === "" || trimmed === "*" || trimmed === "x" || trimmed === "X") return [];
  // hyphen range: "1.2.3 - 2.0.0"
  const hyphen = /^(v?[0-9xX*][0-9xX*._-]*)\s+-\s+(v?[0-9xX*][0-9xX*._-]*)$/.exec(trimmed);
  if (hyphen) {
    const lowerRaw = hyphen[1] ?? "";
    const upperRaw = hyphen[2] ?? "";
    const comparators: Comparator[] = [];
    if (!isWildcard(lowerRaw)) {
      const lowerVersion = parseVersion(lowerRaw);
      if (!lowerVersion) return "invalid";
      comparators.push({ op: ">=", version: lowerVersion });
    } else {
      const bounds = xRangeBounds(lowerRaw);
      if (!bounds) return "invalid";
      comparators.push(...bounds.filter((c) => c.op === ">="));
    }
    if (!isWildcard(upperRaw)) {
      const upperVersion = parseVersion(upperRaw);
      if (!upperVersion) return "invalid";
      comparators.push({ op: "<=", version: upperVersion });
    } else {
      const bounds = xRangeBounds(upperRaw);
      if (!bounds) return "invalid";
      comparators.push(...bounds.filter((c) => c.op === "<" || c.op === "<="));
    }
    return comparators;
  }
  const comparators: Comparator[] = [];
  for (const part of trimmed.split(/\s+/)) {
    const prefix = /^(>=|<=|>|<|=)/.exec(part);
    if (prefix) {
      const op = prefix[1] as Op;
      const rest = part.slice(prefix[1].length);
      if (op === "=") {
        const bounds = xRangeBounds(rest);
        if (!bounds) return "invalid";
        comparators.push(...bounds);
      } else {
        // explicit comparison: npm fills missing components with 0 ("<1.2" → "<1.2.0")
        const version = parseVersion(rest);
        if (!version) return "invalid";
        comparators.push({ op, version });
      }
      continue;
    }
    if (part.startsWith("^")) {
      const bounds = caretBounds(part.slice(1));
      if (bounds.length === 0) return "invalid";
      comparators.push(...bounds);
      continue;
    }
    if (part.startsWith("~")) {
      const bounds = tildeBounds(part.slice(1));
      if (bounds.length === 0) return "invalid";
      comparators.push(...bounds);
      continue;
    }
    const bounds = xRangeBounds(part);
    if (!bounds) return "invalid";
    comparators.push(...bounds);
  }
  return comparators;
}

function isWildcard(raw: string): boolean {
  return /^[vV]?[xX*](\.[xX*])?(\.[xX*])?$/.test(raw.trim());
}

/** Does `version` satisfy the range? Unknown/unparseable ranges → false. */
export function satisfiesRange(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (!parsed) return false;
  if (parsed.prerelease !== null) {
    // prerelease versions only satisfy an exact version string
    return version.trim().replace(/^v/, "") === range.trim().replace(/^v/, "");
  }
  for (const set of range.split("||")) {
    const comparators = parseComparatorSet(set);
    if (comparators === "invalid") continue;
    if (comparators.length === 0) return true; // "*" / empty matches any release
    if (comparators.every((comparator) => satisfiesComparator(parsed, comparator))) return true;
  }
  return false;
}

/**
 * Pick the highest version in `versions` that satisfies `range`.
 * `*`/empty/`latest`-style ranges match any release version.
 */
export function pickVersion(versions: string[], range: string): string | null {
  const candidates = versions
    .filter((v) => parseVersion(v) !== null && satisfiesRange(v, range))
    .sort((a, b) => cmpVersions(parseVersion(a)!, parseVersion(b)!));
  return candidates[candidates.length - 1] ?? null;
}
