// .github/workflows/hosted.yml holds the only secrets of the hosted projects. These are the
// lines that keep them from a pull request, another branch and the public log.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const root = path.resolve(__dirname, '..', '..');
const dir = path.join(root, '.github/workflows');
const text = fs.readFileSync(path.join(dir, 'hosted.yml'), 'utf8');
const workflow = yaml.load(text);
const { guard, run } = workflow.jobs;

/** The jobs and secrets that tools/hosted knows. */
const lib = JSON.parse(
  spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { JOBS, TARGETS } from ${JSON.stringify(path.join(root, 'tools/hosted/hosted-lib.mjs'))};
       process.stdout.write(JSON.stringify({ JOBS, TARGETS }));`,
    ],
    { encoding: 'utf8' },
  ).stdout,
);

test('starts by hand only, with a choice of job and project', () => {
  expect(Object.keys(workflow.on)).toEqual(['workflow_dispatch']);
  const { target, job } = workflow.on.workflow_dispatch.inputs;
  expect(target).toMatchObject({ type: 'choice', required: true });
  expect(target.options).toEqual(Object.keys(lib.TARGETS));
  expect(job).toMatchObject({ type: 'choice', required: true });
  expect([...job.options].sort()).toEqual(Object.keys(lib.JOBS).sort());
});

test('the secrets wait for the guard, on main, and for the environment', () => {
  expect(Object.keys(workflow.jobs)).toEqual(['guard', 'run']);
  expect(guard.if).toBe("github.ref == 'refs/heads/main'");
  expect(guard.environment).toBeUndefined();
  expect(JSON.stringify(guard)).not.toMatch(/secrets\./);
  expect(run.needs).toBe('guard');
  expect(run.if).toBeUndefined();
  expect(run.environment).toBe('${{ inputs.target }}');
  expect(workflow.concurrency['cancel-in-progress']).toBe(false);
});

test('no token can write, and none stays in the checkout', () => {
  expect(workflow.permissions).toEqual({ contents: 'read' });
  expect(guard.permissions).toEqual({ contents: 'read', actions: 'read' });
  expect(run.permissions).toBeUndefined();
  for (const step of [...guard.steps, ...run.steps]) {
    if (/^actions\/checkout@/.test(step.uses ?? '')) {
      expect(step.with['persist-credentials']).toBe(false);
    }
  }
});

test('only the last step has the secrets, each only for the jobs that need it', () => {
  const [last, ...before] = [...run.steps].reverse();
  expect(JSON.stringify([workflow.env, run.env, before])).not.toMatch(/secrets/);
  const jobs = Object.keys(lib.JOBS);
  for (const name of new Set(Object.values(lib.JOBS).flat())) {
    const expression = last.env[name].replace(/^\$\{\{ | \}\}$/g, '');
    // The expression, read as JavaScript: `contains`, `fromJSON` and the operators mean the same.
    const value = new Function('inputs', 'secrets', 'contains', 'fromJSON', `return ${expression}`);
    const gets = jobs.filter(
      (job) => value({ job }, { [name]: 'x' }, (a, b) => a.includes(b), JSON.parse) === 'x',
    );
    expect([name, gets]).toEqual([name, jobs.filter((job) => lib.JOBS[job].includes(name))]);
  }
  expect(Object.keys(last.env).sort()).toEqual(
    ['JOB', 'TARGET', ...new Set(Object.values(lib.JOBS).flat())].sort(),
  );
});

test('no input is pasted into a shell command, and no cache is read', () => {
  for (const step of [...guard.steps, ...run.steps]) {
    expect(step.run ?? '').not.toMatch(/\$\{\{/);
    if (/^actions\/setup-node@/.test(step.uses ?? '')) {
      expect(step.with['package-manager-cache']).toBe(false);
      expect(step.with.cache).toBeUndefined();
    }
  }
});

test('deploys with the CLI version that CI tests with', () => {
  const pinned = (t) => /supabase\/setup-cli@(\S+)[\s\S]*?version: (\S+)/.exec(t).slice(1);
  expect(pinned(text)).toEqual(pinned(fs.readFileSync(path.join(dir, 'ci.yml'), 'utf8')));
});

/** The environments of the other workflows. */
const ENVIRONMENTS = {
  'owner-review.yml': ["${{ needs.look.outputs.ask == 'true' && 'owner-review' || '' }}"],
  'random-failures.yml': [{ name: 'dev', deployment: false }],
};

test('no other workflow uses these environments or secrets, but for one address', () => {
  for (const file of fs.readdirSync(dir).filter((f) => f !== 'hosted.yml')) {
    const other = fs.readFileSync(path.join(dir, file), 'utf8');
    const used = Object.values(yaml.load(other).jobs).flatMap((job) => job.environment ?? []);
    expect([file, used]).toEqual([file, ENVIRONMENTS[file] ?? []]);
    // One address to send problems to. It can't read Sentry or change anything there.
    const send = file === 'random-failures.yml' ? /secrets\.SENTRY_DSN\b/g : /(?!)/;
    expect(other.replace(send, '')).not.toMatch(/secrets\.(SUPABASE|SENTRY)_/);
  }
});

test('the look for random failures is this one job, from main only, with one secret of `dev`', () => {
  const { name, on, ...rest } = yaml.load(
    fs.readFileSync(path.join(dir, 'random-failures.yml'), 'utf8'),
  );
  expect(name).toBe('Random failures');
  // Never for a pull request, whose code or text could ask for more.
  expect(Object.keys(on).sort()).toEqual(['schedule', 'workflow_dispatch']);
  // The whole of it, because the job can reach every key in `dev`: a new step, permission, runner
  // or setting has to be written here too. The versions of the actions are left out.
  for (const step of rest.jobs.look.steps) step.uses &&= step.uses.replace(/@[0-9a-f]{40}$/, '');
  expect(rest).toEqual({
    permissions: { actions: 'read', contents: 'read' },
    concurrency: { group: 'random-failures' },
    jobs: {
      look: {
        if: "github.ref == 'refs/heads/main'",
        'runs-on': 'ubuntu-latest',
        'timeout-minutes': 15,
        environment: { name: 'dev', deployment: false },
        steps: [
          { uses: 'actions/checkout', with: { 'persist-credentials': false } },
          {
            uses: 'actions/setup-node',
            with: { 'node-version-file': '.nvmrc', 'package-manager-cache': false },
          },
          {
            run: 'node tools/ci/random-failures.mjs',
            env: { GH_TOKEN: '${{ github.token }}', SENTRY_DSN: '${{ secrets.SENTRY_DSN }}' },
          },
        ],
      },
    },
  });
});
