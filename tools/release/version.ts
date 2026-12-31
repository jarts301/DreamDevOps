// Works out version numbers from the Git tags. See "Versions and releases" in
// docs/branching-release-ci-plan.md.
//
//   node tools/release/version.ts --label "release: fix" [--label ...]
//
// prints the version the next release gets, such as 0.2.0-beta.3, or nothing when every label is
// `release: none`. A beta holds every merge since the last release, so pass each one's label: the
// strongest counts.
//
//   node tools/release/version.ts --promote v0.2.0-beta.3
//
// prints what promoting a beta makes, as name=value lines for $GITHUB_OUTPUT: the stable version,
// the stable tag before it (empty for the first), and the betas to delete.
//
// The root package.json holds the line: 0.2.0 means that the next stable is in 0.2. Its number is
// the line's own until that is released, then one patch past the newest stable in the line. A
// breaking change raises the line itself, which the Release label check makes sure of, so every
// label that releases something numbers the same way here.
//
// From 1.0, a feature raises the minor version instead. That isn't written yet, so a line of 1.0
// or later is refused.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

/** From the strongest to the weakest. */
export const LABELS = ['release: breaking', 'release: feature', 'release: fix', 'release: none'] as const;
export type Label = (typeof LABELS)[number];

export interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** Null for a stable version. */
  readonly beta: number | null;
}

export function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(text);
  return match === null
    ? null
    : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), beta: match[4] === undefined ? null : Number(match[4]) };
}

/** The version of a release's tag, such as v0.2.0-beta.3. Null for any other tag. */
export function parseTag(tag: string): Version | null {
  return tag.startsWith('v') ? parseVersion(tag.slice(1)) : null;
}

export function format({ major, minor, patch, beta }: Version): string {
  return `${major}.${minor}.${patch}${beta === null ? '' : `-beta.${beta}`}`;
}

/** By number, with a number's betas before its stable. */
function compare(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch || (a.beta ?? Infinity) - (b.beta ?? Infinity) || 0;
}

const sameNumber = (a: Version, b: Version) => a.major === b.major && a.minor === b.minor && a.patch === b.patch;

const versionsOf = (tags: readonly string[]) => tags.map(parseTag).filter((version) => version !== null);

/** Whether head starts a new line after base: a new minor while 0.x, a new major from 1.0. */
export function raisesLine(base: Version, head: Version): boolean {
  return head.major !== base.major ? head.major > base.major : base.major === 0 && head.minor > base.minor;
}

/** The label that counts among several merges'. */
export function strongestLabel(labels: readonly string[]): Label {
  const unknown = labels.find((label) => !(LABELS as readonly string[]).includes(label));
  if (unknown !== undefined) {
    throw new Error(`'${unknown}' isn't a release label. Use one of: ${LABELS.join(', ')}.`);
  }
  const strongest = LABELS.find((label) => labels.includes(label));
  if (strongest === undefined) {
    throw new Error('No release label was given.');
  }
  return strongest;
}

/** The version that a merge with this label releases, or null when it releases nothing. */
export function nextVersion(line: Version, tags: readonly string[], label: Label): string | null {
  if (label === 'release: none') {
    return null;
  }
  if (line.major >= 1) {
    throw new Error(`The line is ${format(line)}. From 1.0 a feature raises the minor version, which this tool doesn't do yet.`);
  }
  const inLine = versionsOf(tags).filter((version) => version.major === line.major && version.minor === line.minor);
  const patch = Math.max(line.patch, ...inLine.filter((version) => version.beta === null).map((version) => version.patch + 1));
  const betas = inLine.filter((version) => version.patch === patch).map((version) => version.beta ?? 0);
  return format({ ...line, patch, beta: Math.max(0, ...betas) + 1 });
}

export interface Promotion {
  readonly stable: string;
  /** The newest stable tag below it, whose release notes the new ones follow. */
  readonly previous: string | null;
  /** Its number's betas, and any left of a number that is already stable. */
  readonly betas: readonly string[];
}

export function promotion(betaTag: string, tags: readonly string[]): Promotion {
  const chosen = parseTag(betaTag);
  if (chosen === null || chosen.beta === null) {
    throw new Error(`'${betaTag}' isn't a beta's tag, such as v0.2.0-beta.3.`);
  }
  if (!tags.includes(betaTag)) {
    throw new Error(`There is no tag '${betaTag}'.`);
  }
  const stable = { ...chosen, beta: null };
  const versions = versionsOf(tags).sort(compare);
  const stables = versions.filter((version) => version.beta === null);
  if (stables.some((version) => sameNumber(version, stable))) {
    throw new Error(`v${format(stable)} is already released.`);
  }
  const previous = stables.findLast((version) => compare(version, stable) < 0);
  // Betas of a number that isn't stable yet stay, such as a fix being prepared for an older line.
  const done = [...stables, stable];
  const betas = versions.filter((version) => version.beta !== null && done.some((other) => sameNumber(version, other)));
  return {
    stable: format(stable),
    previous: previous === undefined ? null : `v${format(previous)}`,
    betas: betas.map((version) => `v${format(version)}`),
  };
}

/** The line, from the text of the root package.json. Null when it isn't a plain version. */
export function lineOf(packageJson: string): Version | null {
  const { version } = JSON.parse(packageJson) as { version?: unknown };
  const parsed = typeof version === 'string' ? parseVersion(version) : null;
  return parsed?.beta === null ? parsed : null;
}

/** The repository's release tags. */
export function releaseTags(): string[] {
  return execFileSync('git', ['tag', '--list', 'v*'], { encoding: 'utf8' }).split(/\r?\n/).filter((tag) => parseTag(tag) !== null);
}

function main(): void {
  const { values } = parseArgs({ options: { label: { type: 'string', multiple: true }, promote: { type: 'string' } } });
  if ((values.label === undefined) === (values.promote === undefined)) {
    throw new Error('Give either --label, once for each merge, or --promote.');
  }
  if (values.promote !== undefined) {
    const { stable, previous, betas } = promotion(values.promote, releaseTags());
    console.log(`stable=${stable}\nprevious=${previous ?? ''}\nbetas=${betas.join(' ')}`);
    return;
  }
  const line = lineOf(readFileSync('package.json', 'utf8'));
  if (line === null) {
    throw new Error("The root package.json's version isn't a plain one, such as 0.2.0.");
  }
  const version = nextVersion(line, releaseTags(), strongestLabel(values.label ?? []));
  if (version !== null) {
    console.log(version);
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
