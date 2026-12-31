import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { IMAGES, chartAt, manifest, packageAt, valuesAt } from './build.ts';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const VERSION = '0.2.0-beta.3';

test("the agent's package.json takes the version, and nothing else changes", () => {
  const before = read('apps/agent/package.json');
  const after = packageAt(before, VERSION);
  assert.deepEqual(JSON.parse(after), { ...JSON.parse(before), version: VERSION });
});

test('the chart and the agent it installs take the version, and its dependencies keep theirs', () => {
  const before = read('charts/dreamdevops-agent/Chart.yaml');
  const after = chartAt(before, VERSION);
  assert.match(after, /^version: 0\.2\.0-beta\.3$/m);
  assert.match(after, /^appVersion: "0\.2\.0-beta\.3"$/m);
  const others = (text: string) => text.split('\n').filter((line) => !/^(version|appVersion):/.test(line));
  assert.deepEqual(others(after), others(before));
});

test("the chart's values name the published image", () => {
  assert.match(valuesAt(read('charts/dreamdevops-agent/values.yaml'), 'ghcr.io/x/agent'), /^image:\n(?: {2}#.*\n)* {2}repository: "ghcr\.io\/x\/agent"$/m);
});

test('a file that no longer looks as expected is an error', () => {
  assert.throws(() => packageAt('{}', VERSION), /found 0/);
  assert.throws(() => chartAt('version: 1\nversion: 2\nappVersion: "1"\n', VERSION), /found 2/);
  assert.throws(() => valuesAt('image:\n  repository: "set"\n', 'x'), /found 0/);
});

test('release.json names each image by its digest at its public address', () => {
  const release = manifest(VERSION, 'abc', [{ name: 'dreamdevops-api', digest: 'sha256:1', sbom: 'api.cdx.json' }], { file: 'chart.tgz', sha256: '2' });
  assert.deepEqual(release, {
    version: VERSION,
    commit: 'abc',
    images: [
      {
        name: 'dreamdevops-api',
        image: 'ghcr.io/jarts301/dreamdevops-api',
        tag: VERSION,
        digest: 'sha256:1',
        reference: 'ghcr.io/jarts301/dreamdevops-api@sha256:1',
        sbom: 'api.cdx.json',
      },
    ],
    chart: { name: 'dreamdevops-agent', chart: 'oci://ghcr.io/jarts301/charts/dreamdevops-agent', version: VERSION, file: 'chart.tgz', sha256: '2' },
  });
});

test('the chart is where the API sends people for it', () => {
  const chart = (manifest(VERSION, 'abc', [], { file: '', sha256: '' }) as { chart: { chart: string } }).chart.chart;
  assert.ok(read('apps/api/src/config/app-config.ts').includes(`DEFAULT_AGENT_CHART = '${chart}'`));
});

test('every image has its Dockerfile', () => {
  for (const { name, build } of IMAGES) {
    const file = build.includes('-f') ? build[build.indexOf('-f') + 1] : `${build.at(-1)}/Dockerfile`;
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), name);
  }
});
