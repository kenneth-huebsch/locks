import {
  CloudFormationClient,
  DescribeStacksCommand,
} from '@aws-sdk/client-cloudformation';
import { execFileSync } from 'node:child_process';
import { assertTargetAccount, TARGET_REGION } from './aws-context.js';

const CDK_BIN = 'node_modules/aws-cdk/bin/cdk';
const APP = 'npx tsx infrastructure/bin/locks.ts';

async function stackExists(stackName: string): Promise<boolean> {
  try {
    await new CloudFormationClient({ region: TARGET_REGION }).send(
      new DescribeStacksCommand({ StackName: stackName }),
    );
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('does not exist')) {
      return false;
    }
    throw error;
  }
}

function destroyExclusively(stackName: string): void {
  execFileSync(
    process.execPath,
    [
      CDK_BIN,
      '--app',
      APP,
      'destroy',
      stackName,
      '--force',
      '--exclusively',
    ],
    { stdio: 'inherit' },
  );
}

await assertTargetAccount();
if (await stackExists('LocksPreviewIdentityStack')) {
  destroyExclusively('LocksPreviewIdentityStack');
}
destroyExclusively('LocksGitHubOidcStack');
