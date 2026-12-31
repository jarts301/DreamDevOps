import { parse } from 'yaml';

/**
 * A blueprint's pipeline, as its workflow file says: the container image it runs in, and
 * the command of each step, in order. Steps that use an action, such as checking out the
 * code, are left out, as the code is already there where the pipeline runs in tests.
 *
 * It's read as YAML, as Forgejo reads it, so a file Forgejo would refuse is refused here
 * too, rather than its commands being found in it and run.
 */
export function pipelineOf(workflow: string): { image: string; steps: string[] } {
  const { jobs } = parse(workflow) as {
    jobs?: Record<string, { container?: { image?: string }; steps?: { run?: string }[] }>;
  };
  const all = Object.values(jobs ?? {});
  const image = all[0]?.container?.image;
  const steps = all.flatMap((job) => job.steps ?? []).flatMap((step) => (step.run === undefined ? [] : [step.run]));
  if (image === undefined || steps.length === 0) {
    throw new Error('The pipeline names no container image or runs nothing.');
  }
  return { image, steps };
}
