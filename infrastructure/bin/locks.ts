#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import {
  LocksGitHubOidcStack,
  LocksPreviewIdentityStack,
  TARGET_ACCOUNT,
  TARGET_ENV,
  TARGET_REGION,
} from '../lib/github-oidc-stack.js';
import { LocksAppStack } from '../lib/locks-app-stack.js';

const account = process.env.CDK_DEFAULT_ACCOUNT ?? '';
const region = process.env.CDK_DEFAULT_REGION ?? '';
if (account !== TARGET_ACCOUNT || region !== TARGET_REGION) {
  throw new Error(
    `Refusing to synthesize: expected AWS account ${TARGET_ACCOUNT} in ${TARGET_REGION}, received account "${account}" in "${region}"`,
  );
}

const app = new App();
const oidcStack = new LocksGitHubOidcStack(app, 'LocksGitHubOidcStack', {
  env: TARGET_ENV,
});
const previewIdentityStack = new LocksPreviewIdentityStack(
  app,
  'LocksPreviewIdentityStack',
  {
    env: TARGET_ENV,
    gitHubProvider: oidcStack.gitHubProvider,
  },
);
previewIdentityStack.addStackDependency(oidcStack);
new LocksAppStack(app, 'LocksAppStack', {
  env: TARGET_ENV,
});
new LocksAppStack(app, 'LocksPreviewStack', {
  env: TARGET_ENV,
  stage: 'preview',
});
