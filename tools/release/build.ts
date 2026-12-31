// Builds everything a release holds. See "What is released" in docs/branching-release-ci-plan.md.
//
//   node tools/release/build.ts version 0.2.0-beta.1
//     Writes the version into this checkout, where the images and the chart take it from. The
//     change is for the build only, and is never committed.
//
//   node tools/release/build.ts images 0.2.0-beta.1 <registry>
//     Builds the images, tagged for the registry they're pushed to, such as localhost:5000/release.
//
//   node tools/release/build.ts files 0.2.0-beta.1 <registry> <folder>
//     Pushes the images, then writes the release's files into the folder: an SBOM of each image,
//     the packaged chart, release.json, which names every image by its digest, and SHA256SUMS.
//
// Between the last two, tools/images/ tries the images and scans them, so nothing is pushed that
// doesn't work.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVersion } from './version.ts';

/** Where people get the release's images and chart, wherever this run pushes them. */
export const PUBLIC_REGISTRY = 'ghcr.io/jarts301';
const CHART = 'dreamdevops-agent';
const SOURCE = 'https://github.com/jarts301/DreamDevOps';

interface Image {
  readonly name: string;
  readonly build: readonly string[];
}

export const IMAGES: readonly Image[] = [
  { name: 'dreamdevops-api', build: ['-f', 'apps/api/Dockerfile', '--target', 'runtime', '.'] },
  { name: 'dreamdevops-dashboard', build: ['-f', 'apps/dashboard/Dockerfile', '.'] },
  { name: 'dreamdevops-agent', build: ['apps/agent'] },
];

/** The Syft that lists applications' images too, in pipelines/build.yaml. */
const SYFT_IMAGE = 'anchore/syft@sha256:b4bb1b42287176252af950fe601bda412ec66dd1ad56762735508eddb0e79dfa';
const HELM_IMAGE = 'alpine/helm:3.22.1@sha256:8191701ad1f82ee3695c87211fcbfe6d7b1bb7df92ac1c8de9ccdb0995a6a2c1';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** Replaces the one place a pattern matches, or fails, so a changed file can't go unnoticed. */
function replaceOnce(text: string, pattern: RegExp, replacement: string, what: string): string {
  const matches = text.match(new RegExp(pattern.source, 'gm'))?.length ?? 0;
  if (matches !== 1) {
    throw new Error(`Expected one ${what}, and found ${matches}.`);
  }
  return text.replace(new RegExp(pattern.source, 'm'), () => replacement);
}

/** The agent's package.json at this version, which it reports to the platform. */
export function packageAt(text: string, version: string): string {
  return replaceOnce(text, /^ {2}"version": "[^"]*"/, `  "version": "${version}"`, 'version in package.json');
}

/** Chart.yaml at this version, for the chart and for the agent it installs. */
export function chartAt(text: string, version: string): string {
  const chart = replaceOnce(text, /^version: .*$/, `version: ${version}`, 'version in Chart.yaml');
  return replaceOnce(chart, /^appVersion: .*$/, `appVersion: "${version}"`, 'appVersion in Chart.yaml');
}

/** The chart's values.yaml, installing the agent from this repository of images. */
export function valuesAt(text: string, repository: string): string {
  return replaceOnce(text, /^ {2}repository: ""$/, `  repository: ${JSON.stringify(repository)}`, 'empty image.repository in values.yaml');
}

export interface BuiltImage {
  readonly name: string;
  readonly digest: string;
  readonly sbom: string;
}

/** What release.json says: enough to run, check and go back to exactly this release. */
export function manifest(version: string, commit: string, images: readonly BuiltImage[], chart: { readonly file: string; readonly sha256: string }): object {
  return {
    version,
    commit,
    images: images.map(({ name, digest, sbom }) => ({
      name,
      image: `${PUBLIC_REGISTRY}/${name}`,
      tag: version,
      digest,
      reference: `${PUBLIC_REGISTRY}/${name}@${digest}`,
      sbom,
    })),
    chart: { name: CHART, chart: `oci://${PUBLIC_REGISTRY}/charts/${CHART}`, version, ...chart },
  };
}

/** Runs a command, and returns what it prints. What it prints as errors is shown. */
function run(command: string, args: readonly string[]): string {
  const { status, stdout, error } = spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 256 * 1024 * 1024 });
  if (error !== undefined) {
    throw error;
  }
  if (status !== 0) {
    throw new Error(`${command} ${args.slice(0, 3).join(' ')} failed:\n${stdout}`);
  }
  return stdout.trim();
}

const commit = () => run('git', ['rev-parse', 'HEAD']);
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function writeVersion(version: string): void {
  const edit = (path: string, change: (text: string, version: string) => string) =>
    writeFileSync(join(ROOT, path), change(readFileSync(join(ROOT, path), 'utf8'), version));
  edit('apps/agent/package.json', packageAt);
  edit(`charts/${CHART}/Chart.yaml`, chartAt);
}

function buildImages(version: string, registry: string): void {
  const labels = { version, revision: commit(), source: SOURCE, licenses: 'Apache-2.0' };
  for (const { name, build } of IMAGES) {
    console.log(`Building ${name} ${version}.`);
    run('docker', [
      // One plain image, without attestations inside, so every container runtime reads it the
      // same way. The release attests its digest instead.
      'build', '--quiet', '--provenance=false', '--sbom=false', '--platform', 'linux/amd64',
      ...Object.entries(labels).flatMap(([key, value]) => ['--label', `org.opencontainers.image.${key}=${value}`]),
      '-t', `${registry}/${name}:${version}`, ...build,
    ]);
  }
}

function pushImage(name: string, version: string, registry: string): string {
  const tag = `${registry}/${name}:${version}`;
  run('docker', ['push', '--quiet', tag]);
  const digests = JSON.parse(run('docker', ['image', 'inspect', '--format', '{{json .RepoDigests}}', tag])) as string[];
  const digest = digests.find((reference) => reference.startsWith(`${registry}/${name}@`))?.split('@')[1];
  if (digest === undefined) {
    throw new Error(`${tag} has no digest after its push.`);
  }
  return digest;
}

function writeSbom(tag: string, path: string): void {
  writeFileSync(path, run('docker', ['run', '--rm', '-v', '/var/run/docker.sock:/var/run/docker.sock', SYFT_IMAGE, `docker:${tag}`, '--output', 'cyclonedx-json', '--quiet']));
}

/** Packages the chart in a copy, and checks it as people will install it. */
function packageChart(version: string, folder: string): string {
  const work = mkdtempSync(join(tmpdir(), 'dreamdevops-chart-'));
  try {
    cpSync(join(ROOT, 'charts', CHART), join(work, CHART), { recursive: true });
    const values = join(work, CHART, 'values.yaml');
    writeFileSync(values, valuesAt(readFileSync(values, 'utf8'), `${PUBLIC_REGISTRY}/${CHART}`));
    const file = `${CHART}-chart-${version}.tgz`;
    // Helm works inside its container, and only the package comes out, on its standard output.
    const { status, stdout, error } = spawnSync('docker', [
      'run', '--rm', '-v', `${work}:/source:ro`, '--entrypoint', 'sh', HELM_IMAGE, '-ec',
      `{
        cp -r /source/${CHART} /tmp/${CHART}
        cd /tmp
        helm repo add fluxcd-community https://fluxcd-community.github.io/helm-charts
        helm dependency build ${CHART}
        helm package ${CHART}
        set -- --namespace dreamdevops-system --set platformUrl=https://dreamdevops.example.com --set registrationToken=example
        helm lint ${CHART}-${version}.tgz "$@"
        helm template ${CHART} ${CHART}-${version}.tgz "$@" > rendered.yaml
        grep -F 'image: "${PUBLIC_REGISTRY}/${CHART}:${version}"' rendered.yaml
      } >&2
      cat ${CHART}-${version}.tgz`,
    ], { stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 64 * 1024 * 1024 });
    if (error !== undefined) {
      throw error;
    }
    if (status !== 0) {
      throw new Error('The chart could not be packaged.');
    }
    writeFileSync(join(folder, file), stdout);
    return file;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function writeFiles(version: string, registry: string, folder: string): void {
  mkdirSync(folder, { recursive: true });
  if (readdirSync(folder).length > 0) {
    throw new Error(`${folder} isn't empty.`);
  }
  // The chart first: if it can't be packaged, no image is pushed.
  const chart = packageChart(version, folder);
  const built = IMAGES.map(({ name }) => {
    const sbom = `${name}-${version}.cdx.json`;
    writeSbom(`${registry}/${name}:${version}`, join(folder, sbom));
    return { name, sbom, digest: pushImage(name, version, registry) };
  });
  const release = manifest(version, commit(), built, { file: chart, sha256: sha256(join(folder, chart)) });
  writeFileSync(join(folder, 'release.json'), `${JSON.stringify(release, null, 2)}\n`);
  const sums = readdirSync(folder).sort().map((file) => `${sha256(join(folder, file))}  ${file}\n`);
  writeFileSync(join(folder, 'SHA256SUMS'), sums.join(''));
  console.log(readFileSync(join(folder, 'release.json'), 'utf8'));
}

function main([action, version, registry, folder]: readonly string[]): void {
  if (version === undefined || parseVersion(version) === null) {
    throw new Error(`'${version ?? ''}' isn't a version, such as 0.2.0-beta.1.`);
  }
  if (action === 'version') {
    writeVersion(version);
  } else if (action === 'images' && registry !== undefined) {
    buildImages(version, registry);
  } else if (action === 'files' && registry !== undefined && folder !== undefined) {
    writeFiles(version, registry, resolve(folder));
  } else {
    throw new Error('Usage: node tools/release/build.ts version|images|files <version> [<registry>] [<folder>]');
  }
}

if (import.meta.main) {
  main(process.argv.slice(2));
}
