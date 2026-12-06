import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { LocksAppStack } from '../lib/locks-app-stack.js';
import {
  LocksGitHubOidcStack,
  LocksPreviewIdentityStack,
  TARGET_ENV,
} from '../lib/github-oidc-stack.js';

describe('LocksPreviewStack', () => {
  const app = new App();
  const template = Template.fromStack(
    new LocksAppStack(app, 'LocksPreviewStack', {
      env: TARGET_ENV,
      stage: 'preview',
    }),
  );

  it('uses preview names and does not touch the production domain or schedules', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'locks-preview',
    });
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: 'locks-preview-580956784928-us-east-1-site',
    });
    template.resourceCountIs('AWS::Scheduler::Schedule', 0);
    template.resourceCountIs('AWS::Route53::RecordSet', 0);
    template.resourceCountIs('AWS::Cognito::UserPoolUser', 0);
    const json = JSON.stringify(template.toJSON());
    expect(json).not.toContain('locks.inov8.cc');
    expect(json).not.toContain('table/locks"');
    expect(json).toContain('LOCKS_STAGE');
    expect(json).toContain('preview');
  });

  it('exposes the preview clock and grade routes with the Cognito authorizer', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      AuthorizationType: 'JWT',
      RouteKey: 'GET /api/preview/clock',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      AuthorizationType: 'JWT',
      RouteKey: 'PUT /api/preview/clock',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      AuthorizationType: 'JWT',
      RouteKey: 'POST /api/preview/grade',
    });
    template.hasResourceProperties('AWS::ApiGatewayV2::Route', {
      AuthorizationType: 'JWT',
      RouteKey: 'POST /api/preview/picks/reset',
    });
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: Match.anyValue(),
    });
  });

  it('caps every preview log group at 14 days and leaves API access logs off', () => {
    const groups = template.findResources('AWS::Logs::LogGroup');
    const names = Object.values(groups).map(
      (group) => group.Properties.LogGroupName as string,
    );
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    for (const group of Object.values(groups)) {
      expect(group.Properties.RetentionInDays).toBe(14);
      expect(String(group.Properties.LogGroupName)).toMatch(
        /^\/aws\/lambda\/LocksPreviewStack-/,
      );
    }
    const functions = template.findResources('AWS::Lambda::Function');
    expect(Object.keys(functions)).toHaveLength(names.length);
    for (const fn of Object.values(functions)) {
      expect(fn.Properties.LoggingConfig.LogGroup).toBeDefined();
    }
    const stages = template.findResources('AWS::ApiGatewayV2::Stage');
    for (const stage of Object.values(stages)) {
      expect(stage.Properties.AccessLogSettings).toBeUndefined();
    }
    expect(JSON.stringify(template.toJSON())).toContain(
      '"PointInTimeRecoveryEnabled":true',
    );
  });

  it('covers create, tag, update, and delete for every preview resource type', () => {
    const identityApp = new App();
    const oidc = new LocksGitHubOidcStack(identityApp, 'LocksGitHubOidcStack', {
      env: TARGET_ENV,
    });
    const identity = new LocksPreviewIdentityStack(
      identityApp,
      'LocksPreviewIdentityStack',
      {
        env: TARGET_ENV,
        gitHubProvider: oidc.gitHubProvider,
      },
    );
    const statements = Object.values(
      Template.fromStack(identity).findResources('AWS::IAM::ManagedPolicy'),
    )
      .filter((policy) =>
        [
          'LocksPreviewCloudFormationExecutionPolicy',
          'LocksPreviewIamExecutionPolicy',
        ].includes(policy.Properties.ManagedPolicyName),
      )
      .flatMap(
        (policy) =>
          policy.Properties.PolicyDocument.Statement as PolicyStatement[],
      );
    const actions = new Set(
      statements.flatMap((statement) =>
        Array.isArray(statement.Action) ? statement.Action : [statement.Action],
      ),
    );
    const types = new Set(
      Object.values(template.toJSON().Resources).map(
        (resource) => (resource as { Type: string }).Type,
      ),
    );
    // CDK adds this at assembly time. It has no AWS API.
    types.delete('AWS::CDK::Metadata');

    expect([...types].sort()).toEqual(Object.keys(RESOURCE_IAM).sort());
    for (const type of types) {
      const required = RESOURCE_IAM[type];
      for (const action of [
        ...required.create,
        ...required.tag,
        ...required.update,
        ...required.delete,
      ]) {
        expect(actions, `${type} ${action}`).toContain(action);
      }
    }

    const api = statements.find((statement) =>
      asList(statement.Action).includes('apigateway:POST'),
    );
    expect(asList(api?.Resource)).toContain(
      'arn:aws:apigateway:us-east-1::/*',
    );
    const cognitoTag = statements.find((statement) =>
      asList(statement.Action).includes('cognito-idp:TagResource'),
    );
    expect(cognitoTag?.Condition).toBeUndefined();
    expect(asList(cognitoTag?.Resource).join(' ')).not.toContain('table/locks"');
  });
});

/** IAM the preview execution role must hold for each synthesized resource. */
const RESOURCE_IAM: Record<
  string,
  { create: string[]; tag: string[]; update: string[]; delete: string[] }
> = {
  'AWS::ApiGatewayV2::Api': {
    create: ['apigateway:POST'],
    tag: ['apigateway:POST'],
    update: ['apigateway:PATCH'],
    delete: ['apigateway:DELETE'],
  },
  'AWS::ApiGatewayV2::Authorizer': {
    create: ['apigateway:POST'],
    tag: ['apigateway:POST'],
    update: ['apigateway:PATCH'],
    delete: ['apigateway:DELETE'],
  },
  'AWS::ApiGatewayV2::Integration': {
    create: ['apigateway:POST'],
    tag: ['apigateway:POST'],
    update: ['apigateway:PATCH'],
    delete: ['apigateway:DELETE'],
  },
  'AWS::ApiGatewayV2::Route': {
    create: ['apigateway:POST'],
    tag: ['apigateway:POST'],
    update: ['apigateway:PATCH'],
    delete: ['apigateway:DELETE'],
  },
  'AWS::ApiGatewayV2::Stage': {
    create: ['apigateway:POST'],
    tag: ['apigateway:POST'],
    update: ['apigateway:PATCH'],
    delete: ['apigateway:DELETE'],
  },
  'AWS::CloudFront::Distribution': {
    create: ['cloudfront:CreateDistribution'],
    tag: ['cloudfront:TagResource'],
    update: ['cloudfront:UpdateDistribution'],
    delete: ['cloudfront:DeleteDistribution'],
  },
  'AWS::CloudFront::Function': {
    create: ['cloudfront:CreateFunction', 'cloudfront:PublishFunction'],
    tag: ['cloudfront:TagResource'],
    update: ['cloudfront:UpdateFunction'],
    delete: ['cloudfront:DeleteFunction'],
  },
  'AWS::CloudFront::OriginAccessControl': {
    create: ['cloudfront:CreateOriginAccessControl'],
    tag: ['cloudfront:TagResource'],
    update: ['cloudfront:UpdateOriginAccessControl'],
    delete: ['cloudfront:DeleteOriginAccessControl'],
  },
  'AWS::Cognito::UserPool': {
    create: ['cognito-idp:CreateUserPool'],
    tag: ['cognito-idp:TagResource'],
    update: ['cognito-idp:UpdateUserPool'],
    delete: ['cognito-idp:DeleteUserPool'],
  },
  'AWS::Cognito::UserPoolClient': {
    create: ['cognito-idp:CreateUserPoolClient'],
    tag: ['cognito-idp:TagResource'],
    update: ['cognito-idp:UpdateUserPoolClient'],
    delete: ['cognito-idp:DeleteUserPoolClient'],
  },
  'AWS::Cognito::UserPoolDomain': {
    create: ['cognito-idp:CreateUserPoolDomain'],
    tag: ['cognito-idp:TagResource'],
    update: ['cognito-idp:DescribeUserPoolDomain'],
    delete: ['cognito-idp:DeleteUserPoolDomain'],
  },
  'AWS::DynamoDB::Table': {
    create: ['dynamodb:CreateTable'],
    tag: ['dynamodb:TagResource'],
    update: ['dynamodb:UpdateTable'],
    delete: ['dynamodb:DeleteTable'],
  },
  'AWS::IAM::Policy': {
    create: ['iam:PutRolePolicy'],
    tag: ['iam:TagRole'],
    update: ['iam:PutRolePolicy'],
    delete: ['iam:DeleteRolePolicy'],
  },
  'AWS::IAM::Role': {
    create: ['iam:CreateRole'],
    tag: ['iam:TagRole'],
    update: ['iam:UpdateAssumeRolePolicy'],
    delete: ['iam:DeleteRole'],
  },
  'AWS::Lambda::Function': {
    create: ['lambda:CreateFunction'],
    tag: ['lambda:TagResource'],
    update: ['lambda:UpdateFunctionCode', 'lambda:UpdateFunctionConfiguration'],
    delete: ['lambda:DeleteFunction'],
  },
  'AWS::Lambda::Permission': {
    create: ['lambda:AddPermission'],
    tag: ['lambda:TagResource'],
    update: ['lambda:GetPolicy'],
    delete: ['lambda:RemovePermission'],
  },
  'AWS::S3::Bucket': {
    create: ['s3:CreateBucket'],
    tag: ['s3:PutBucketTagging'],
    update: ['s3:PutEncryptionConfiguration', 's3:PutBucketPublicAccessBlock'],
    delete: ['s3:DeleteBucket'],
  },
  'AWS::S3::BucketPolicy': {
    create: ['s3:PutBucketPolicy'],
    tag: ['s3:PutBucketTagging'],
    update: ['s3:PutBucketPolicy'],
    delete: ['s3:DeleteBucketPolicy'],
  },
  'AWS::Logs::LogGroup': {
    create: ['logs:CreateLogGroup'],
    tag: ['logs:TagLogGroup'],
    update: ['logs:PutRetentionPolicy'],
    delete: ['logs:DeleteLogGroup'],
  },
  'Custom::S3AutoDeleteObjects': {
    create: ['lambda:InvokeFunction'],
    tag: ['lambda:TagResource'],
    update: ['lambda:UpdateFunctionCode'],
    delete: ['lambda:InvokeFunction', 'lambda:DeleteFunction'],
  },
};

interface PolicyStatement {
  Action: string | string[];
  Condition?: unknown;
  Resource?: string | string[];
}

function asList(value: string | string[] | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  return Array.isArray(value) ? value : [value];
}
