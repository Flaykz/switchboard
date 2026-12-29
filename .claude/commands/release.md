Rewrite the notes of an already published release.

Releases are published by CI on each push to `main` (semantic-release): never bump a version, tag, or publish by hand. This command only edits the notes of an existing release, and only after the user approved them.

Always pass `-R Flaykz/switchboard` to `gh`: the remote goes through an SSH alias that `gh` does not recognize.

## Step 1 — Draft the notes (stop point)

1. Take the release the user named, or else the latest one: `gh release view [{tag}] -R Flaykz/switchboard --json tagName,body`
2. Find the previous tag with `git fetch origin --tags` then `git describe --tags --abbrev=0 {tag}^`, and read all commits between them: `git log {prev_tag}..{tag} --format="%B---"`
3. Write the notes and print them in full in the chat.

End the turn with the notes and a single line asking the user to confirm. Do not run `gh release edit` and do not take any further action in that turn.

## Step 2 — Apply (only after the user confirms)

```
gh release edit {tag} -R Flaykz/switchboard --notes "..."
```

If the user asks for edits to the notes first, revise and show them again, then wait for confirmation again.

## Release notes format

```
## What's Changed

### {Category}
- {change description}

### {Category}
- {change description}
```

Group changes by category (e.g. "Features", "Bug Fixes", "Performance Improvements", etc.).

## Writing the release notes

Write them for the person using the app, not for someone reading the git log. Read every commit between the tags so nothing user-facing gets missed — but the notes describe what changed for the user, they are not a summary of each commit.

Each entry says what the user will notice: what the app did before, what it does now. Don't name internal symbols, columns, migrations, or files.

Leave out:

- **Fixes for bugs introduced after the previous tag.** The user never ran that code, so there's nothing to announce. Describe only the net change since the last release.
- Refactors, schema migrations, test-only changes, and dev tooling with no visible effect.
- Cosmetic tweaks too small to notice — padding, font sizes, color nudges.
- **Anything not confirmed to actually work.** If a change is unverified or known broken, raise it with the user instead of listing it.

Collapse a feature and its follow-up fixes into a single entry describing where things landed. Several commits often add up to one user-facing change; one commit sometimes makes several.

A short release with three real entries beats a padded one with twelve. If nothing user-facing changed, say so plainly.
