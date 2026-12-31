// Scans images for known vulnerabilities with Trivy:
//
//   node tools/images/scan.ts <image> [...]
//
// Lists what is serious and has a fix, and fails only for what is critical. New ones are found
// every day, so a stricter check would stop pull requests that have nothing to do with them.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

/** The Trivy that scans applications' images too, in pipelines/build.yaml. */
const TRIVY_IMAGE = 'aquasec/trivy@sha256:8f6bb947dbc528902e11f2f5be52f7b519f6a39d5d148f41166f2040499768fb';
const ATTEMPTS = 3;
const RETRY_MS = 10_000;

const cache = `dreamdevops-trivy-${randomBytes(4).toString('hex')}`;

/** Whether Trivy passed. */
function trivy(args: readonly string[], show = true): boolean {
  const { status, error } = spawnSync(
    'docker',
    ['run', '--rm', '-v', '/var/run/docker.sock:/var/run/docker.sock', '-v', `${cache}:/root/.cache`, TRIVY_IMAGE, 'image', '--quiet', ...args],
    { stdio: ['ignore', show ? 'inherit' : 'ignore', 'inherit'] },
  );
  if (error !== undefined) {
    throw error;
  }
  return status === 0;
}

const images = process.argv.slice(2);
if (images.length === 0) {
  throw new Error('Usage: node tools/images/scan.ts <image> [...]');
}
try {
  for (let attempt = 1; !trivy(['--download-db-only']); attempt += 1) {
    if (attempt === ATTEMPTS) {
      throw new Error("Trivy's list of vulnerabilities could not be downloaded.");
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
  }
  const scan = ['--scanners', 'vuln', '--ignore-unfixed', '--skip-db-update'];
  for (const image of images) {
    if (!trivy([...scan, '--severity', 'HIGH,CRITICAL', image])) {
      throw new Error(`${image} could not be scanned.`);
    }
    if (!trivy([...scan, '--severity', 'CRITICAL', '--exit-code', '1', image], false)) {
      console.log(`::error::${image} has a critical vulnerability that has a fix.`);
      process.exitCode = 1;
    }
  }
} finally {
  spawnSync('docker', ['volume', 'rm', cache]);
}
