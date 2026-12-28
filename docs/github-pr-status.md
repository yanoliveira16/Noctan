# Verified GitHub PR status for project board

The project link is the source of authority: only explicitly configured
`owner/repo` or exact `https://github.com/owner/repo` (optional clone suffix)
is eligible. The board's existing scope filter selects PRs actually cited
inside that project's assigned threads. Cross-project/other-repo citations
and malformed URLs stay UNKNOWN. No arbitrary lookup route is exposed.

A board read returns immediately, with UNKNOWN for an uncached or expired PR.
A bounded background read uses the local GitHub CLI command
`gh pr view NUMBER --repo github.com/OWNER/REPO --json number,state,mergedAt,isDraft,url`
using a fixed argument vector (no shell), hidden window, timeout, capped output,
and existing CLI user authentication; no tokens are requested or exported.
See [official gh pr view](https://cli.github.com/manual/gh_pr_view) and
[gh environment](https://cli.github.com/manual/gh_environment).
If gh is unavailable, not authenticated, lacks access, times out, or returns
anything inconsistent with the exact PR, the state remains UNKNOWN. The
response includes only `state` (OPEN/MERGED/CLOSED/UNKNOWN),
`isDraft` (boolean/null), `mergedAt` (timestamp/null), and `checkedAt`
(timestamp of last valid/failed lookup or null for unqueried/expired). It never
contains raw errors, title/body, credentials or an inferred merge.

Two process slots globally; at most 12 new PRs scheduled per board read, 24
in-flight/queued globally, 256 cached entries; successful reads 60s, failed
reads 120s. Later board reads can fill remaining citations in bounded slices.
Cache entries are scoped to exact project ID, repo and number. No polling timer,
GitHub Actions, mutations, merges, AI or background read without a board request.
Archived/unlinked projects do not query.

Runtime depends on a local, already authenticated gh binary on PATH; if the
installation has only a token in an unrelated agent process or lacks gh login,
status is unknown, not guessed. Inherited token variables and unrelated
provider keys are omitted from the child environment, and only existing
user-level gh credential storage is used. No account or installation changes
are made. Tests use mock process/CLI responses and source integration; no
actual signed-in GitHub queries were made on behalf of the user for this draft.
