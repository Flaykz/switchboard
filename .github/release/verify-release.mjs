// semantic-release plugin, run before the tag is created: a publication must
// carry the version and the commit the packages were built from.
export function verifyRelease(_pluginConfig, { env, options, nextRelease }) {
  if (options.dryRun) return;
  if (nextRelease.version !== env.BUILT_VERSION) {
    throw new Error(`Version to publish is ${nextRelease.version}, but the packages were built as ${env.BUILT_VERSION || '(unset)'}`);
  }
  if (nextRelease.gitHead !== env.GITHUB_SHA) {
    throw new Error(`Commit to publish is ${nextRelease.gitHead}, but the packages were built from ${env.GITHUB_SHA || '(unset)'}`);
  }
}
