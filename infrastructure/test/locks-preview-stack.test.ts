import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { LocksAppStack } from '../lib/locks-app-stack.js';
import { TARGET_ENV } from '../lib/github-oidc-stack.js';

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
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: Match.anyValue(),
    });
  });
});
