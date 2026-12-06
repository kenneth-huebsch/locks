# Preview stack

An isolated copy of Locks for replaying the 2025 playoffs. It does not use the
production table, bucket, user pool, API, or domain.

## Before the first preview deploy

The production GitHub deploy role cannot create `LocksPreviewStack`. Foundation
IAM has to be updated once, from an operator machine, not from GitHub Actions.

`npm run deploy:oidc` does that in one command. It updates `LocksGitHubOidcStack`
first, which is the change that lets the bootstrap CloudFormation role
(`cdk-hnb659fds-cfn-exec-role-580956784928-us-east-1`) create the preview
roles and policies. It then waits 60 seconds, because IAM is eventually
consistent, and only then deploys `LocksPreviewIdentityStack`. Creating those
roles in the same stack update as the policy change fails with `AccessDenied`
and can leave the roles behind.

That adds preview-only roles, a preview permissions boundary, and trust for the
GitHub environment named `preview`. It does not change the production role's
main-branch trust or the production table policy.

Create the GitHub environment `preview` on `kenneth-huebsch/locks` if it does
not exist (Settings → Environments). No secrets are required. The workflow's
OIDC subject is `environment:preview`, not a branch name.

### Clean up the failed 32b62b1 deploy first

The failed update rolled back to `UPDATE_ROLLBACK_COMPLETE`.
`LocksPreviewRuntimeBoundary` was deleted. `LocksPreviewGitHubRole` and
`LocksPreviewCloudFormationExecutionRole` may still exist outside the stack,
and `LocksPreviewDeployRole` may too. Delete any of those that are still
present before re-running. Use the same admin profile that ran the failed
deploy. Change `$AwsProfile` if that profile has a different name.

```powershell
$AwsProfile = "kenneth.huebsch@gmail.com"
$Account = aws sts get-caller-identity --profile $AwsProfile --query Account --output text
if ($Account -ne "580956784928") { throw "Wrong AWS account: $Account" }

function ConvertTo-AwsTextList([string]$Text) {
  if ([string]::IsNullOrWhiteSpace($Text) -or $Text.Trim() -eq "None") { return @() }
  return @($Text -split "\s+" | Where-Object { $_ -and $_ -ne "None" })
}

$RoleNames = @(
  "LocksPreviewGitHubRole",
  "LocksPreviewCloudFormationExecutionRole",
  "LocksPreviewDeployRole"
)
foreach ($RoleName in $RoleNames) {
  aws iam get-role --role-name $RoleName --profile $AwsProfile | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "$RoleName is absent"
    continue
  }
  Write-Host "Deleting $RoleName"
  $Attached = aws iam list-attached-role-policies --role-name $RoleName --profile $AwsProfile --query "AttachedPolicies[].PolicyArn" --output text
  foreach ($PolicyArn in (ConvertTo-AwsTextList $Attached)) {
    aws iam detach-role-policy --role-name $RoleName --policy-arn $PolicyArn --profile $AwsProfile
  }
  $Inline = aws iam list-role-policies --role-name $RoleName --profile $AwsProfile --query "PolicyNames[]" --output text
  foreach ($PolicyName in (ConvertTo-AwsTextList $Inline)) {
    aws iam delete-role-policy --role-name $RoleName --policy-name $PolicyName --profile $AwsProfile
  }
  aws iam delete-role --role-name $RoleName --profile $AwsProfile
}

$PolicyNames = @(
  "LocksPreviewRuntimeBoundary",
  "LocksPreviewCloudFormationExecutionPolicy",
  "LocksPreviewIamExecutionPolicy"
)
foreach ($PolicyName in $PolicyNames) {
  $PolicyArn = "arn:aws:iam::${Account}:policy/$PolicyName"
  aws iam get-policy --policy-arn $PolicyArn --profile $AwsProfile | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "$PolicyName is absent"
    continue
  }
  $AttachedRoles = aws iam list-entities-for-policy --policy-arn $PolicyArn --profile $AwsProfile --query "PolicyRoles[].RoleName" --output text
  foreach ($RoleName in (ConvertTo-AwsTextList $AttachedRoles)) {
    aws iam detach-role-policy --role-name $RoleName --policy-arn $PolicyArn --profile $AwsProfile
  }
  $Versions = aws iam list-policy-versions --policy-arn $PolicyArn --profile $AwsProfile --query "Versions[?IsDefaultVersion==``false``].VersionId" --output text
  foreach ($VersionId in (ConvertTo-AwsTextList $Versions)) {
    aws iam delete-policy-version --policy-arn $PolicyArn --version-id $VersionId --profile $AwsProfile
  }
  aws iam delete-policy --policy-arn $PolicyArn --profile $AwsProfile
  Write-Host "Deleted $PolicyName"
}
```

### Re-run

From this branch, after the cleanup, with the same admin profile:

```powershell
$AwsProfile = "kenneth.huebsch@gmail.com"
$Account = aws sts get-caller-identity --profile $AwsProfile --query Account --output text
if ($Account -ne "580956784928") { throw "Wrong AWS account: $Account" }
$env:AWS_PROFILE = $AwsProfile
$env:AWS_REGION = "us-east-1"
$env:AWS_DEFAULT_REGION = "us-east-1"
npm run deploy:oidc
```

`deploy:oidc` is the only command to run. It deploys `LocksGitHubOidcStack`,
waits 60 seconds, then deploys `LocksPreviewIdentityStack`. Do not deploy the
two stacks in one `cdk deploy` command. That skips the wait.

Run it again after any change to `LocksPreviewDeployRole`,
`LocksPreviewGitHubRole`, or the preview execution policies. The Preview
workflow uses those roles as they exist in AWS. A code change does not update
them. Re-run `deploy:oidc` before re-running a failed Preview job.

If `LocksPreviewStack` is `ROLLBACK_COMPLETE` or `ROLLBACK_FAILED`, the Preview
workflow deletes that stack with the deploy role and then creates it again.

## Deploy

GitHub only shows **Run workflow** for files that already exist on `main`.
This workflow is started from the pull request instead.

1. On the PR branch, edit `preview.config.json`. Set `"action"` to `deploy`
   and put the invite addresses in `"emails"`. The first address is the
   seeded regular-season winner. Push that commit to the PR branch.
2. On the pull request, add the label `preview`.

The workflow checks out that PR’s head commit. Cognito emails each address a
temporary password. The log does not print passwords. The first address
becomes the seeded regular-season winner (fake Week 18 picks). Everyone else
is seeded with losses. Playoff games are the real 2025 ESPN matchups, stored
as not-yet-final so grading can fill scores.

A later push to the same PR runs the workflow again while the label stays on.
The job prints the CloudFront URL when publish finishes. Log in there. There
is no custom domain.

Fork pull requests never run this job. The job also refuses a head repository
that is not `kenneth-huebsch/locks`. The AWS role only trusts the GitHub
environment `preview`, which fork workflows cannot enter.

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
for whether a kickoff has passed and for copying a final score. A missed
pick burns when the clock reaches kickoff, so the burn line shows before
Grade now. Other players' picks stay hidden until the clock is at or after
that game's kickoff.

A round is shown only after the previous one is complete. Complete means the
slate has every game for that round (6 Wild Card, 4 Divisional, 2 Conference,
1 Super Bowl), each game is stored as final, and the clock is at least four
hours past every kickoff. The same rule uses real time in production. The
newest open round is listed first. Later rounds stay hidden even when ESPN
has already published their matchups, and those games cannot be picked or
burned and do not use a confidence value. In preview, Grade now is what
writes the finals the clock is allowed to reveal. Before Wild Card shows
only Wild Card. After Wild Card is graded and the clock is past those games,
Divisional appears above it. Conference and the Super Bowl follow the same
way.

Once a game is scored (final, with a score, and four hours past kickoff),
each pick line is `Name · Abbr · value`, using the stored ESPN abbreviation.
Every scored label uses the same shape, border, and weight. A correct line
is green (`green-950` on `green-100`). A wrong line and a burn both use the
same plain red (`red-950` on `red-100`). A burn reads `Name · Missed · value`.
The words Correct, Incorrect, and Burned are only in the accessible name.
Lines for games that are not scored yet keep their earlier wording. The app has
one light theme. An unchanged saved pick keeps Update
pick gray until the team or the value on that card actually changes. Discard
sits next to Update pick only while the card differs from the saved pick,
and it restores those saved values in the browser without calling the API.

The status line always shows the stored preview time, including after Grade
now and a reload. It says the clock uses real time only when no preview time
is stored. Moving the clock earlier keeps real picks and removes finals,
scores, and burns after the new time. **Reset my picks** deletes only the
signed-in player's playoff picks and burns. The banner also shows the short
git sha of the published preview build. None of these controls exist on the
production site.

Preview CloudWatch log groups are kept for 14 days. That retention is set
only on `LocksPreviewStack`. Production log groups and DynamoDB
point-in-time recovery are unchanged. The preview API does not write access
logs.

Reset and rewind delete a pick and its confidence claim in one transaction.
`dynamodb:DeleteItem` is on `LocksPreviewRuntimeBoundary`. Until the next
`npm run deploy:oidc`, a denied delete is stored as a voided row with its
claim cleared. The next save replaces that placeholder, so it does not come
back as a taken value. After that foundation deploy, the same rewind removes
the row.

## Destroy

Set `"action"` to `destroy` in `preview.config.json` and push to the PR.
Leave the `preview` label on. That deletes `LocksPreviewStack` only.
Production stacks are not in the workflow.
