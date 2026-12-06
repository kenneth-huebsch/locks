# Locks

Invite-only NFL pick pool: **ATS locks** (up to three against-the-spread picks
per week) plus a parallel **survivor** challenge (one straight-up team per week,
no reuse, eliminate on loss/tie/miss). Same week UI — tap a team, then **Lock**
and/or **Survive**.

After every Week 18 game is final, standings crown the best regular-season
record (most wins, then fewest losses; ties are co-leaders). A separate
**playoff confidence** pool then opens for the same players: 13 straight-up
games, each value 1–13 used once. A correct pick scores that value. Missing
kickoff burns the lowest unused value for 0. A pick can change until that
game starts. The next round appears only after the previous one is complete:
every game in it is final, and the clock is at least four hours past each
kickoff. A final score is applied only after that four-hour mark. Other
players' picks stay hidden until kickoff. Once a game is scored, each line
is `Name · Abbr · value` (green if correct, the same plain red if wrong or
burned). **Update pick** stays gray until the card changes. **Discard**
restores the saved team and value in the browser and does not call the API.

## Current deployment

| Item | Value |
|---|---|
| Application | https://locks.inov8.cc |
| CloudFront fallback | https://d141pq884g4gai.cloudfront.net |
| AWS account | `580956784928` |
| AWS region | `us-east-1` |
| Production branch | `main` |
| Login | Invite-only Cognito managed login |
| Current users | Kenny, Jack, Eric |
| Data | DynamoDB table `locks` (games slate, ATS picks, survivor, playoff pool) |

One-time survivor seed (after deploy): `npm run seed:survivor` (account guard +
`LocksAppPublishRole`).

## Architecture

- React, Vite, TypeScript, and Tailwind CSS
- Private S3 origin behind CloudFront
- Cognito managed login using Authorization Code and PKCE
- API Gateway HTTP API with a Cognito JWT authorizer
- Lambda and encrypted DynamoDB
- EventBridge Scheduler group and a future Lambda execution role
- GitHub Actions deployment using repository- and branch-restricted OIDC

Production resources are defined in `LocksGitHubOidcStack` and `LocksAppStack`.
`LocksPreviewIdentityStack` and `LocksPreviewStack` are a separate replay
environment and are not deployed from `main`. The target is fixed to account
`580956784928` in `us-east-1`.

```mermaid
flowchart LR
  Browser[Browser] --> CloudFront[CloudFront]
  CloudFront --> S3[Private S3]
  CloudFront --> Api[API Gateway]
  Browser --> Cognito[Cognito]
  Api --> Lambda[Current-week Lambda]
  Lambda --> DynamoDB[DynamoDB]
  GitHub[GitHub main] --> Oidc[GitHub OIDC role]
  Oidc --> AppDeploy[App deploy role]
  AppDeploy --> AppCfn[App CloudFormation role]
  Local[Approved local operator] --> Foundation[Foundation CDK path]
```

The foundation and application use separate deployment identities. GitHub can
deploy only `LocksAppStack`; it cannot assume the generic CDK bootstrap deploy
role or change the OIDC foundation. Application runtime roles are capped by a
permissions boundary.


## Frontend navigation (current UX)

- Header **Weeks** dropdown defaults to the current week.
- Current week: single-pending-pick entry UI.
- Past weeks: read-only Picks Board for that week.
- **Playoffs** opens once Week 18 is final. Rounds appear one at a time, newest on top.
- Demo path: mock weeks 1–3 when `VITE_USE_MOCK_WEEKS` is not `false` (no historical API yet).

## Repository guide

- `src/`: React application
- `backend/functions/`: Lambda handlers
- `shared/`: shared API and fixture types
- `infrastructure/`: TypeScript CDK stacks and assertions
- `scripts/`: guarded publishing, configuration, and seeding
- `.github/workflows/deploy.yml`: OIDC deployment of `LocksAppStack` from `main`
- `.github/workflows/preview.yml`: label-gated preview deploy. See `.agent/skills/operating-locks/preview.md`
- `PLAN.md`: product roadmap and later phases
- `AGENTS.md`: mandatory rules for coding agents
- `.agent/skills/managing-locks-infrastructure/`: agent infrastructure runbook

## Local verification

Use Node.js 22 or newer.

```powershell
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

CDK synthesis resolves the current AWS identity. Set the approved profile and
run the account guard first:

```powershell
$Profile = "kenneth.huebsch@gmail.com"
$ExpectedAccount = "580956784928"
$Account = aws sts get-caller-identity --profile $Profile --query Account --output text
if ($Account -ne $ExpectedAccount) { throw "Expected AWS account $ExpectedAccount, received $Account" }
$env:AWS_PROFILE = $Profile
$env:AWS_REGION = "us-east-1"
$env:AWS_DEFAULT_REGION = "us-east-1"
npm run synth
```

Never continue with bootstrap, deployment, publishing, seeding, or teardown if
that guard fails.

## One-time bootstrap and GitHub OIDC

These commands are intentionally local. The deployment workflow cannot assume
its role until this setup exists.

```powershell
$Profile = "kenneth.huebsch@gmail.com"
$ExpectedAccount = "580956784928"
$Account = aws sts get-caller-identity --profile $Profile --query Account --output text
if ($Account -ne $ExpectedAccount) { throw "Expected AWS account $ExpectedAccount, received $Account" }
$env:AWS_PROFILE = $Profile
$env:AWS_REGION = "us-east-1"
$env:AWS_DEFAULT_REGION = "us-east-1"

npx cdk bootstrap "aws://580956784928/us-east-1" --profile $Profile
npm run deploy:oidc
npx cdk bootstrap "aws://580956784928/us-east-1" `
  --profile $Profile `
  --cloudformation-execution-policies "arn:aws:iam::580956784928:policy/LocksCdkExecutionPolicy" `
  --cloudformation-execution-policies "arn:aws:iam::580956784928:policy/LocksCdkIamExecutionPolicy"
```

The initial bootstrap uses its default `AdministratorAccess` policy so the
OIDC stack can create the foundation policies, application deployment roles,
and application runtime boundary. The second bootstrap update replaces that
default with the two foundation-only policies. Repeating the policy option is
the current CDK CLI syntax for attaching multiple policies.

The GitHub role trusts only the id-qualified main-branch subject
`repo:kenneth-huebsch@25780362/locks@1317783805:ref:refs/heads/main`
(not the classic `repo:kenneth-huebsch/locks:ref:refs/heads/main` form).
This repository's Actions OIDC tokens use owner/repo numeric IDs in `sub`.
It cannot assume the generic bootstrap deploy role. `LocksAppStack` always uses `LocksAppDeployRole` and
`LocksAppCloudFormationExecutionRole`; only the GitHub role and
`arn:aws:iam::580956784928:user/coding-agent` can assume the application deploy
role. Bootstrap file, image, and lookup roles remain available for CDK assets
and lookups. Mira assumes `LocksAppPublishRole` for static-site publishing and
seeding; that role cannot deploy CloudFormation or mutate foundation IAM.

## Recovery from the earlier scoped bootstrap

This production account has already completed the migration. Use this recovery
sequence only if an older environment still has the pre-separation execution
policies. It must temporarily
restore bootstrap administrator execution so CloudFormation can create the new
roles, policies, and boundary. Pause the `main` deployment workflow before the
first command because the old GitHub role can still assume the generic deploy
role during this brief administrator migration window. Run this exact sequence
after the account guard:

```powershell
npx cdk bootstrap "aws://580956784928/us-east-1" `
  --profile $Profile `
  --cloudformation-execution-policies "arn:aws:iam::aws:policy/AdministratorAccess"
npm run deploy:oidc
npx cdk bootstrap "aws://580956784928/us-east-1" `
  --profile $Profile `
  --cloudformation-execution-policies "arn:aws:iam::580956784928:policy/LocksCdkExecutionPolicy" `
  --cloudformation-execution-policies "arn:aws:iam::580956784928:policy/LocksCdkIamExecutionPolicy"
npm run deploy:infrastructure
```

Do not leave the bootstrap execution role on `AdministratorAccess`. The final
bootstrap command removes it, and the final application deployment records the
dedicated application execution role on the existing stack. Resume the
workflow only after all four commands succeed.

## Deployment

For a local deployment, repeat the account guard above, then run:

```powershell
npm run deploy:infrastructure
npm run deploy:app
```

From Mira's container, use `AWS_PROFILE=coding-agent` for CDK and
`AWS_PROFILE=locks-publish` for `deploy:app`. Both paths require the same
account guard and explicit mutation approval.

`deploy:app` reads CloudFormation outputs, creates the same-origin runtime
configuration, builds and synchronizes the SPA, idempotently writes the
canonical game fixture, and invalidates CloudFront.

After the one-time OIDC setup, a push to `main` runs the same checks and deploys
only `LocksAppStack`. The workflow asserts the STS account before any
deployment and contains no long-lived AWS credentials.

**Agents and operators:** treating "merge/push `main`" as non-deploying is
incorrect. The **Deploy** workflow is the standard production release path for
app and SPA changes. Check recent runs with
`gh run list --repo kenneth-huebsch/locks --branch main --workflow Deploy`.
Detailed agent rules live in `AGENTS.md` and `.agent/skills/deploying-locks/`.

## Operational notes

- Normal application deployment is `npm run deploy:infrastructure` followed by
  `npm run deploy:app`; Mira uses separate `coding-agent` and `locks-publish`
  profiles for those commands.
- Foundation or IAM changes use `npm run deploy:oidc` locally and require
  explicit approval. They are intentionally excluded from GitHub Actions.
  That command is the prerequisite for the preview stack: it updates
  `LocksGitHubOidcStack`, waits 60 seconds, then deploys
  `LocksPreviewIdentityStack`. Do not put both stacks in one `cdk deploy`.
- The preview site is deployed by the Preview workflow on a same-repo pull
  request labeled `preview`, reading `preview.config.json` (`deploy` or
  `destroy`). A later push retriggers it while the label stays on. Destroy
  deletes only `LocksPreviewStack`. Details:
  `.agent/skills/operating-locks/preview.md`.
- Never leave the bootstrap CloudFormation execution role attached to
  `AdministratorAccess`. Its normal state is the two scoped Locks CDK policies.
- Remove temporary operator policies from `coding-agent` after bootstrap or
  recovery work.
- No AWS Budget exists by user choice. Monitor AWS Billing and Cost Explorer
  manually.
- Odds API key is set in SSM (`/locks/odds-api-key`); only `sync-odds` reads it.
  Grading uses ESPN scoreboard (no key). See
  `.agent/skills/operating-locks/odds-management.md`.
- `docs/data-model.md` documents DynamoDB keys, grading, and quota TTL.
- The DynamoDB table has point-in-time recovery, but the table, Cognito pool,
  and site bucket use destroy-oriented Phase 1 removal policies.
- A high-severity `brace-expansion` advisory is bundled inside the latest CDK
  tooling dependency. It is not shipped in the SPA or Lambda; update CDK when
  AWS releases a version containing the patched bundle.

## Login

The app creates only `kenneth.huebsch@gmail.com`. Cognito emails that address a
temporary password. Open the `DistributionDomainName` output, choose **Sign
in**, and complete Cognito’s required password-change flow. The authenticated
page then loads the seeded Week 1 game through `/api/week/current`.

## Teardown

Run the account guard first, then destroy the application before the OIDC
bootstrap resources:

```powershell
npm run destroy:app
npm run destroy:oidc
aws cloudformation delete-stack `
  --stack-name CDKToolkit `
  --region us-east-1 `
  --profile "kenneth.huebsch@gmail.com"
aws cloudformation wait stack-delete-complete `
  --stack-name CDKToolkit `
  --region us-east-1 `
  --profile "kenneth.huebsch@gmail.com"
aws iam delete-policy `
  --policy-arn "arn:aws:iam::580956784928:policy/LocksCdkExecutionPolicy" `
  --profile "kenneth.huebsch@gmail.com"
aws iam delete-policy `
  --policy-arn "arn:aws:iam::580956784928:policy/LocksCdkIamExecutionPolicy" `
  --profile "kenneth.huebsch@gmail.com"
```

The app bucket and DynamoDB table use destroy policies for this foundation.
The dedicated application roles, their execution policies, and the runtime
boundary are removed with the OIDC stack after the application is gone.
The CDK execution policies are retained during OIDC stack deletion so they
remain available to finish teardown, then removed explicitly above. No SSM
parameter or AWS Budget is created.
