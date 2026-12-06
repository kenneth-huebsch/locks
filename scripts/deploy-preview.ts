import {
  CloudFrontClient,
  CreateInvalidationCommand,
} from '@aws-sdk/client-cloudfront';
import {
  CloudFormationClient,
  DescribeStacksCommand,
} from '@aws-sdk/client-cloudformation';
import {
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { execFileSync } from 'node:child_process';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { extname, join, relative, resolve, sep } from 'node:path';
import { PREVIEW_TABLE_NAME } from '../shared/stage.js';
import { TARGET_REGION, assertTargetAccount } from './aws-context.js';
import { createRuntimeConfig } from './runtime-config.js';
import { runNpmScript } from './npm-command.js';

const STACK_NAME = 'LocksPreviewStack';

async function main(): Promise<void> {
  await assertTargetAccount();
  const stacks = await new CloudFormationClient({ region: TARGET_REGION }).send(
    new DescribeStacksCommand({ StackName: STACK_NAME }),
  );
  const stack = stacks.Stacks?.[0];
  if (!stack || stack.StackName !== STACK_NAME) {
    throw new Error('LocksPreviewStack was not found');
  }
  const outputs = Object.fromEntries(
    (stack.Outputs ?? []).map(({ OutputKey, OutputValue }) => [
      OutputKey ?? '',
      OutputValue ?? '',
    ]),
  );
  if (outputs.TableName !== PREVIEW_TABLE_NAME) {
    throw new Error(`Refusing to publish; table is ${outputs.TableName ?? 'missing'}`);
  }
  const bucket = outputs.SiteBucketName;
  const distributionId = outputs.DistributionId;
  const domain = outputs.DistributionDomainName;
  if (!bucket?.startsWith('locks-preview-') || !distributionId || !domain) {
    throw new Error('Preview stack outputs are incomplete');
  }

  const buildSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  const runtimeConfig = createRuntimeConfig(outputs, {
    stage: 'preview',
    buildSha,
  });
  await mkdir('public', { recursive: true });
  await writeFile(
    'public/runtime-config.json',
    `${JSON.stringify(runtimeConfig, null, 2)}\n`,
  );
  runNpmScript('build');

  const s3 = new S3Client({ region: TARGET_REGION });
  const root = resolve('dist');
  const files = await listFiles(root);
  for (const path of files) {
    const key = relative(root, path).split(sep).join('/');
    await s3.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: await readFile(path),
        ContentType: contentType(path),
        CacheControl: key.startsWith('assets/')
          ? 'public,max-age=31536000,immutable'
          : 'no-cache',
      }),
    );
  }
  await new CloudFrontClient({ region: TARGET_REGION }).send(
    new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: `preview-${Date.now()}`,
        Paths: { Quantity: 1, Items: ['/*'] },
      },
    }),
  );
  console.log(`Published preview site https://${domain}`);
  console.log(`PREVIEW_TABLE_NAME=${outputs.TableName}`);
  console.log(`PREVIEW_USER_POOL_ID=${outputs.UserPoolId}`);
  console.log(`PREVIEW_USER_POOL_CLIENT_ID=${outputs.UserPoolClientId}`);
  console.log(`PREVIEW_SITE_URL=https://${domain}`);
}

function contentType(path: string): string {
  switch (extname(path)) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'text/javascript';
    case '.css':
      return 'text/css';
    case '.json':
      return 'application/json';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    default:
      return 'application/octet-stream';
  }
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = await Promise.all(
    entries.map(async (entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? listFiles(path) : [path];
    }),
  );
  return files.flat();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Preview publish failed');
  process.exit(1);
});
