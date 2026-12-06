import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { assertTargetAccount } from './aws-context.js';

/** IAM policy updates are eventually consistent. The second stack must wait. */
export const IAM_PROPAGATION_WAIT_MS = 60_000;

const CDK_BIN = 'node_modules/aws-cdk/bin/cdk';
const APP = 'npx tsx infrastructure/bin/locks.ts';

function deployExclusively(stackName: string): void {
  execFileSync(
    process.execPath,
    [
      CDK_BIN,
      '--app',
      APP,
      'deploy',
      stackName,
      '--require-approval',
      'never',
      '--exclusively',
    ],
    { stdio: 'inherit' },
  );
}

await assertTargetAccount();
deployExclusively('LocksGitHubOidcStack');
console.log(
  `Waiting ${IAM_PROPAGATION_WAIT_MS / 1000}s for LocksCdkIamExecutionPolicy to propagate before creating preview roles.`,
);
await delay(IAM_PROPAGATION_WAIT_MS);
deployExclusively('LocksPreviewIdentityStack');
