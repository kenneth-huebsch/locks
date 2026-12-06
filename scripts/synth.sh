#!/usr/bin/env bash
# synth.sh — run cdk synth with the required account/region env vars.
# Used by CI and harness verification where AWS env vars aren't pre-set.
set -euo pipefail
# CI must not inherit a foreign account. CDK overwrites CDK_DEFAULT_* from
# whatever credentials it can see, and that fails the account guard.
unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_PROFILE AWS_DEFAULT_PROFILE
export AWS_REGION=us-east-1
export AWS_DEFAULT_REGION=us-east-1
export CDK_DEFAULT_ACCOUNT=580956784928
export CDK_DEFAULT_REGION=us-east-1
exec npm run synth
