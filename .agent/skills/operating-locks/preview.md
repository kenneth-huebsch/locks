# Preview stack

An isolated copy of Locks for replaying the 2025 playoffs. It does not use the
production table, bucket, user pool, API, or domain.

## Before the first preview deploy

The production GitHub deploy role cannot create `LocksPreviewStack`. The
foundation stack must be updated once, from an operator machine with permission
to deploy `LocksGitHubOidcStack` (not from GitHub Actions):

```bash
AWS_PROFILE=coding-agent npm run deploy:oidc
```

That adds preview-only roles, a preview permissions boundary, and trust for the
GitHub environment named `preview`. It does not change the production role's
main-branch trust or the production table policy.

Create the GitHub environment `preview` on `kenneth-huebsch/locks` if it does
not exist (Settings → Environments). No secrets are required. The workflow's
OIDC subject is `environment:preview`, not a branch name.

## Deploy

Actions → **Preview** → Run workflow, on the branch you want to test.

| Input | Deploy | Destroy |
|---|---|---|
| `action` | `deploy` | `destroy` |
| `emails` | Comma-separated addresses to invite | Leave empty |

Cognito emails each address a temporary password. The workflow does not print
passwords. The first address becomes the seeded regular-season winner (fake
Week 18 picks). Everyone else is seeded with losses. Playoff games are the
real 2025 ESPN matchups, stored as not-yet-final so grading can fill scores.

The job prints the CloudFront URL when publish finishes. Log in there. There
is no custom domain.

## Clock and grading

The amber **Preview clock** panel is only rendered when the site's runtime
config says `stage: preview`. The API ignores the clock unless the Lambda
environment is both `LOCKS_STAGE=preview` and `TABLE_NAME=locks-preview`.
Production has neither, and the production API has no `/api/preview/*` routes.

Presets:

| Button | Time |
|---|---|
| Before Wild Card | 2026-01-09T18:00:00Z |
| After Wild Card | 2026-01-13T18:00:00Z |
| After Divisional | 2026-01-19T18:00:00Z |
| After Conference | 2026-01-26T18:00:00Z |
| After Super Bowl | 2026-02-09T18:00:00Z |

Set a preset, make or skip picks, then **Grade now**. Grading uses that clock
for burns and for whether a kickoff has passed. Other players' picks stay
hidden until the clock is at or after that game's kickoff.

## Destroy

Run the same workflow with `action` = `destroy`. That deletes
`LocksPreviewStack` only. Production stacks are not in the workflow.
