// Runs semantic-release from the repository root.
// With --dry-run: writes `version=X.Y.Z` (or an empty value) to $GITHUB_OUTPUT.
// Without: publishes, and fails if nothing was published although main is still
// at the built commit.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import semanticRelease from 'semantic-release';

const dryRun = process.argv.includes('--dry-run');
const result = await semanticRelease({ dryRun });
const version = result ? result.nextRelease.version : '';

if (dryRun) {
  console.log(version ? `Next version: ${version}` : 'No release for this push');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
} else if (!version) {
  const remote = execFileSync('git', ['ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8' }).split('\t')[0];
  if (remote && remote !== process.env.GITHUB_SHA) {
    // The run queued for the newer commit releases these changes too.
    console.log(`::notice::main moved to ${remote}: the run for that commit takes over, nothing published here`);
  } else {
    console.log('::error::Packages were built but nothing was published. Check whether the tag already exists (see "Releasing" in the README).');
    process.exitCode = 1;
  }
}
