import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import {
  LocksGitHubOidcStack,
  LocksPreviewIdentityStack,
  TARGET_ENV,
} from '../lib/github-oidc-stack.js';

describe('LocksGitHubOidcStack', () => {
  const app = new App();
  const template = Template.fromStack(
    new LocksGitHubOidcStack(app, 'LocksGitHubOidcStack', {
      env: TARGET_ENV,
    }),
  );

  it('grants the bootstrap role preview identity permissions without creating those identities', () => {
    const statements = managedPolicyStatements(template).LocksCdkIamExecutionPolicy;
    const roles = statements.find(({ Sid }) => Sid === 'Roles');
    const inline = statements.find(({ Sid }) => Sid === 'InlineRolePolicies');
    const policies = statements.find(({ Sid }) => Sid === 'Policies');
    const attach = statements.find(
      ({ Sid }) => Sid === 'AttachPreviewExecutionPolicies',
    );
    expect(roles).toBeDefined();
    expect(inline).toBeDefined();
    expect(policies).toBeDefined();
    expect(attach).toBeDefined();
    if (!roles || !inline || !policies || !attach) {
      return;
    }
    const previewRoles = [
      'arn:aws:iam::580956784928:role/LocksPreviewGitHubRole',
      'arn:aws:iam::580956784928:role/LocksPreviewDeployRole',
      'arn:aws:iam::580956784928:role/LocksPreviewCloudFormationExecutionRole',
    ];
    const previewPolicies = [
      'arn:aws:iam::580956784928:policy/LocksPreviewRuntimeBoundary',
      'arn:aws:iam::580956784928:policy/LocksPreviewCloudFormationExecutionPolicy',
      'arn:aws:iam::580956784928:policy/LocksPreviewIamExecutionPolicy',
    ];

    expect(toArray(roles.Action).sort()).toEqual([
      'iam:CreateRole',
      'iam:DeleteRole',
      'iam:GetRole',
      'iam:ListAttachedRolePolicies',
      'iam:ListRolePolicies',
      'iam:TagRole',
      'iam:UntagRole',
      'iam:UpdateAssumeRolePolicy',
    ]);
    expect(toArray(roles.Resource)).toEqual(
      expect.arrayContaining(previewRoles),
    );
    expect(toArray(inline.Action).sort()).toEqual([
      'iam:DeleteRolePolicy',
      'iam:GetRolePolicy',
      'iam:PutRolePolicy',
    ]);
    expect(toArray(inline.Resource)).toEqual(
      expect.arrayContaining(previewRoles.slice(0, 2)),
    );
    expect(toArray(inline.Resource)).not.toContain(previewRoles[2]);
    expect(toArray(policies.Action)).toEqual(
      expect.arrayContaining([
        'iam:CreatePolicy',
        'iam:CreatePolicyVersion',
        'iam:DeletePolicy',
        'iam:DeletePolicyVersion',
        'iam:GetPolicy',
        'iam:GetPolicyVersion',
        'iam:ListPolicyVersions',
        'iam:SetDefaultPolicyVersion',
        'iam:TagPolicy',
        'iam:UntagPolicy',
      ]),
    );
    expect(toArray(policies.Resource)).toEqual(
      expect.arrayContaining(previewPolicies),
    );
    expect(attach).toMatchObject({
      Action: ['iam:AttachRolePolicy', 'iam:DetachRolePolicy'],
      Resource: previewRoles[2],
      Condition: {
        StringEquals: {
          'iam:PolicyARN': previewPolicies.slice(1),
        },
      },
    });

    const roleNames = Object.values(
      template.findResources('AWS::IAM::Role'),
    ).map((role) => role.Properties.RoleName);
    const policyNames = Object.values(
      template.findResources('AWS::IAM::ManagedPolicy'),
    ).map((policy) => policy.Properties.ManagedPolicyName);
    for (const name of [
      'LocksPreviewGitHubRole',
      'LocksPreviewDeployRole',
      'LocksPreviewCloudFormationExecutionRole',
    ]) {
      expect(roleNames).not.toContain(name);
    }
    for (const name of [
      'LocksPreviewRuntimeBoundary',
      'LocksPreviewCloudFormationExecutionPolicy',
      'LocksPreviewIamExecutionPolicy',
    ]) {
      expect(policyNames).not.toContain(name);
    }
  });

  it('restricts GitHub trust to the locks main branch', () => {
    template.hasResourceProperties('Custom::AWSCDKOpenIdConnectProvider', {
      Url: 'https://token.actions.githubusercontent.com',
      ClientIDList: ['sts.amazonaws.com'],
    });
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'sts:AssumeRoleWithWebIdentity',
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                'token.actions.githubusercontent.com:sub':
                  'repo:kenneth-huebsch@25780362/locks@1317783805:ref:refs/heads/main',
              },
            },
          }),
        ]),
      },
    });
  });

  it('uses scoped deployment policies instead of administrator access', () => {
    const roles = template.findResources('AWS::IAM::Role');
    expect(JSON.stringify(roles)).not.toContain('AdministratorAccess');
    expect(JSON.stringify(roles)).not.toContain('"Action":"*"');
    expect(JSON.stringify(roles)).toContain('sts:AssumeRole');
  });

  it('allows CloudFormation to manage the invited Cognito user lifecycle', () => {
    template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'cognito-idp:AdminCreateUser',
              'cognito-idp:AdminDeleteUser',
              'cognito-idp:AdminGetUser',
            ]),
          }),
        ]),
      },
    });
  });

  it('allows CloudFormation to read only the CDK bootstrap version parameter', () => {
    template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'ssm:GetParameters',
            Effect: 'Allow',
            Resource:
              'arn:aws:ssm:us-east-1:580956784928:parameter/cdk-bootstrap/hnb659fds/version',
          }),
        ]),
      },
    });
  });

  it('lets only app CloudFormation read the exact bootstrap version', () => {
    const policies = managedPolicyStatements(template);
    const appStatement =
      policies.LocksAppCloudFormationExecutionPolicy.find(({ Action }) =>
        toArray(Action).includes('ssm:GetParameters'),
      );

    expect(appStatement).toEqual({
      Action: 'ssm:GetParameters',
      Effect: 'Allow',
      Resource:
        'arn:aws:ssm:us-east-1:580956784928:parameter/cdk-bootstrap/hnb659fds/version',
      Sid: 'BootstrapVersion',
    });
    expect(
      policies.LocksAppRuntimeBoundary.flatMap(({ Action }) =>
        toArray(Action),
      ),
    ).not.toContain('ssm:GetParameters');
  });

  it('supports API tagging and scheduler rollback without service wildcards', () => {
    template.hasResourceProperties('AWS::IAM::ManagedPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: Match.arrayWith([
              'apigateway:TagResource',
              'apigateway:UntagResource',
            ]),
          }),
          Match.objectLike({
            Action: Match.arrayWith([
              'scheduler:DeleteSchedule',
            ]),
          }),
        ]),
      },
    });

    const policies = template.findResources('AWS::IAM::ManagedPolicy');
    expect(JSON.stringify(policies)).not.toContain('"apigateway:*"');
    expect(JSON.stringify(policies)).not.toContain('"scheduler:*"');
  });

  it('scopes custom-domain certificate and DNS management to the app', () => {
    const statements =
      managedPolicyStatements(template).LocksAppCloudFormationExecutionPolicy;

    expect(statements).toEqual(
      expect.arrayContaining([
        {
          Action: 'acm:RequestCertificate',
          Effect: 'Allow',
          Resource: '*',
          Sid: 'AcmRequest',
        },
        expect.objectContaining({
          Action: expect.arrayContaining([
            'acm:DescribeCertificate',
            'acm:DeleteCertificate',
            'acm:AddTagsToCertificate',
            'acm:RemoveTagsFromCertificate',
            'acm:ListTagsForCertificate',
          ]),
          Effect: 'Allow',
          Resource:
            'arn:aws:acm:us-east-1:580956784928:certificate/*',
          Sid: 'AcmCertificate',
        }),
        {
          Action: expect.arrayContaining([
            'route53:GetHostedZone',
            'route53:ListResourceRecordSets',
            'route53:ChangeResourceRecordSets',
          ]),
          Effect: 'Allow',
          Resource: 'arn:aws:route53:::hostedzone/Z0077616YT47LAXJAQQ6',
          Sid: 'Route53HostedZone',
        },
        {
          Action: 'route53:GetChange',
          Effect: 'Allow',
          Resource: 'arn:aws:route53:::change/*',
          Sid: 'Route53Changes',
        },
      ]),
    );
  });

  it('invokes only Locks custom-resource and app runtime functions', () => {
    const invokeStatements = Object.values(managedPolicyStatements(template))
      .flat()
      .filter(({ Action }) =>
        Array.isArray(Action)
          ? Action.includes('lambda:InvokeFunction')
          : Action === 'lambda:InvokeFunction',
      );

    expect(invokeStatements).toEqual([
      {
        Action: 'lambda:InvokeFunction',
        Effect: 'Allow',
        Resource:
          'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-*',
        Sid: 'SchedulerInvokeTargets',
      },
      {
        Action: 'lambda:InvokeFunction',
        Effect: 'Allow',
        Resource:
          'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-*',
        Sid: 'Invoke',
      },
      {
        Action: 'lambda:InvokeFunction',
        Effect: 'Allow',
        Resource:
          'arn:aws:lambda:us-east-1:580956784928:function:LocksGitHubOidcStack-*',
        Sid: 'InvokeOidc',
      },
    ]);
  });

  it('never grants IAM actions against every resource', () => {
    const statements = Object.values(managedPolicyStatements(template)).flat();

    for (const statement of statements) {
      const actions = toArray(statement.Action);
      if (actions.some((action) => action.startsWith('iam:'))) {
        expect(toArray(statement.Resource)).not.toContain('*');
      }
    }
  });

  it('isolates only unsupported create actions on every resource', () => {
    const statements = Object.values(managedPolicyStatements(template)).flat();
    const wildcardActions = statements
      .filter((statement) => toArray(statement.Resource).includes('*'))
      .flatMap((statement) => toArray(statement.Action))
      .sort();

    expect(wildcardActions).toEqual([
      'acm:RequestCertificate',
      'cloudfront:CreateDistribution',
      'cloudfront:CreateFunction',
      'cloudfront:CreateOriginAccessControl',
      'cognito-idp:CreateUserPool',
      // Account-scoped list APIs used by coding-agent live verification.
      'lambda:ListFunctions',
      'scheduler:ListScheduleGroups',
      'scheduler:ListSchedules',
    ]);
    expect(wildcardActions.every((action) => !action.endsWith(':*'))).toBe(true);
  });

  it('keeps every execution and boundary policy comfortably sized', () => {
    const policies = managedPolicyStatements(template);
    const resources = template.findResources('AWS::IAM::ManagedPolicy');

    expect(Object.keys(policies).sort()).toEqual([
      'LocksAppCloudFormationExecutionPolicy',
      'LocksAppIamExecutionPolicy',
      'LocksAppRuntimeBoundary',
      'LocksCdkExecutionPolicy',
      'LocksCdkIamExecutionPolicy',
      'LocksCodingAgentReadPolicy',
    ]);
    const resourcesByName = Object.fromEntries(
      Object.values(resources).map((resource) => [
        resource.Properties.ManagedPolicyName,
        resource,
      ]),
    );
    expect(
      resourcesByName.LocksCdkExecutionPolicy.Properties.Roles,
    ).toEqual([
      'cdk-hnb659fds-cfn-exec-role-580956784928-us-east-1',
    ]);
    expect(
      resourcesByName.LocksCdkIamExecutionPolicy.Properties.Roles,
    ).toEqual([
      'cdk-hnb659fds-cfn-exec-role-580956784928-us-east-1',
    ]);
    expect(resourcesByName.LocksAppRuntimeBoundary.Properties.Roles).toBeUndefined();
    for (const statements of Object.values(policies)) {
      const policyDocument = {
        Version: '2012-10-17',
        Statement: statements,
      };
      // Keep at least ~600 characters below IAM's 6,144-character limit.
      expect(JSON.stringify(policyDocument).length).toBeLessThanOrEqual(5_500);
    }
  });

  it('outputs both execution policy ARNs for bootstrap adoption', () => {
    template.hasOutput('CdkExecutionPolicyArn', {});
    template.hasOutput('CdkIamExecutionPolicyArn', {});
  });

  it('preserves deployed fixed-name policy replacement properties', () => {
    const resources = template.findResources('AWS::IAM::ManagedPolicy');

    expect(resources.CdkExecutionPolicy7229B59A).toMatchObject({
      Properties: {
        Description:
          'CloudFormation permissions for the Locks application stack',
        ManagedPolicyName: 'LocksCdkExecutionPolicy',
        Path: '/',
      },
    });
    expect(resources.CdkIamExecutionPolicy109909DF).toMatchObject({
      Properties: {
        Description:
          'CloudFormation permissions for Locks identity and bootstrap resources',
        ManagedPolicyName: 'LocksCdkIamExecutionPolicy',
        Path: '/',
      },
    });
  });

  it('lets GitHub assume only app deployment and bootstrap support roles', () => {
    const statements = inlineRoleStatements(
      template,
      'LocksGitHubDeployRole',
    );
    const assumeResources = statements
      .filter(({ Action }) => toArray(Action).includes('sts:AssumeRole'))
      .flatMap(({ Resource }) => toArray(Resource))
      .sort();

    expect(assumeResources).toEqual([
      'arn:aws:iam::580956784928:role/LocksAppDeployRole',
      'arn:aws:iam::580956784928:role/cdk-hnb659fds-file-publishing-role-580956784928-us-east-1',
      'arn:aws:iam::580956784928:role/cdk-hnb659fds-image-publishing-role-580956784928-us-east-1',
      'arn:aws:iam::580956784928:role/cdk-hnb659fds-lookup-role-580956784928-us-east-1',
    ]);
    expect(assumeResources).not.toContain(
      'arn:aws:iam::580956784928:role/cdk-hnb659fds-deploy-role-580956784928-us-east-1',
    );
    const actions = statements.flatMap(({ Action }) => toArray(Action));
    expect(
      actions.filter((action) =>
        [
          'cloudformation:CreateChangeSet',
          'cloudformation:CreateStack',
          'cloudformation:ExecuteChangeSet',
          'cloudformation:UpdateStack',
        ].includes(action),
      ),
    ).toEqual([]);
  });

  it('creates stack-specific application deployment identities', () => {
    const appDeployRole = roleByName(template, 'LocksAppDeployRole');
    roleByName(template, 'LocksAppCloudFormationExecutionRole');
    const trust = JSON.stringify(
      appDeployRole.Properties.AssumeRolePolicyDocument,
    );

    expect(trust).toContain(
      '"Fn::GetAtt":["GitHubDeployRoleED73FD64","Arn"]',
    );
    expect(trust).toContain(
      'arn:aws:iam::580956784928:user/coding-agent',
    );

    const statements = inlineRoleStatements(template, 'LocksAppDeployRole');
    const passRole = statements.find(({ Action }) =>
      toArray(Action).includes('iam:PassRole'),
    );
    expect(passRole).toMatchObject({
      Resource:
        'arn:aws:iam::580956784928:role/LocksAppCloudFormationExecutionRole',
      Condition: {
        StringEquals: {
          'iam:PassedToService': 'cloudformation.amazonaws.com',
        },
      },
    });

    const cloudFormationResources = statements
      .filter(({ Action }) =>
        toArray(Action).some((action) =>
          action.startsWith('cloudformation:'),
        ),
      )
      .flatMap(({ Resource }) => toArray(Resource));
    expect(cloudFormationResources.length).toBeGreaterThan(0);
    expect(
      cloudFormationResources.every(
        (resource) =>
          resource.includes(':stack/LocksAppStack/') ||
          resource.includes(':changeSet/'),
      ),
    ).toBe(true);
    for (const action of [
      'cloudformation:CreateChangeSet',
      'cloudformation:CreateStack',
      'cloudformation:UpdateStack',
    ]) {
      expect(
        statements.find(({ Action }) => toArray(Action).includes(action)),
      ).toMatchObject({
        Condition: {
          StringEquals: {
            'cloudformation:RoleArn':
              'arn:aws:iam::580956784928:role/LocksAppCloudFormationExecutionRole',
          },
        },
      });
    }
  });

  it('creates the GitHub role before using it as an app deploy principal', () => {
    const roles = template.findResources('AWS::IAM::Role');
    const appDeployRole = roles.AppDeployRole78A91266;

    expect(appDeployRole.DependsOn).toContain(
      'GitHubDeployRoleED73FD64',
    );
    expect(
      appDeployRole.Properties.AssumeRolePolicyDocument.Statement,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          Principal: {
            AWS: {
              'Fn::GetAtt': ['GitHubDeployRoleED73FD64', 'Arn'],
            },
          },
        }),
      ]),
    );
  });

  it('requires the app boundary for role creation and allowlists attachments', () => {
    const statements = appExecutionStatements(template);

    expect(statements).toBeDefined();
    expect(
      statements.find(({ Action }) =>
        toArray(Action).includes('iam:CreateRole'),
      ),
    ).toMatchObject({
      Resource: 'arn:aws:iam::580956784928:role/LocksAppStack-*',
      Condition: {
        StringEquals: {
          'iam:PermissionsBoundary':
            'arn:aws:iam::580956784928:policy/LocksAppRuntimeBoundary',
        },
      },
    });
    expect(
      statements.find(({ Action }) =>
        toArray(Action).includes('iam:AttachRolePolicy'),
      ),
    ).toMatchObject({
      Resource: 'arn:aws:iam::580956784928:role/LocksAppStack-*',
      Condition: {
        StringEquals: {
          'iam:PolicyARN':
            'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole',
        },
      },
    });
    expect(
      statements.flatMap(({ Action }) => toArray(Action)),
    ).not.toContain('iam:DeleteRolePermissionsBoundary');
  });

  it('prevents app execution from mutating foundation and deployment identities', () => {
    const statements = appExecutionStatements(template);
    const iamStatements = statements.filter(({ Action }) =>
      toArray(Action).some((action) => action.startsWith('iam:')),
    );
    const resources = iamStatements.flatMap(({ Resource }) =>
      toArray(Resource),
    );

    expect(resources).not.toContain('*');
    expect(JSON.stringify(resources)).not.toContain('LocksGitHub');
    expect(JSON.stringify(resources)).not.toContain('cdk-hnb659fds');
    expect(JSON.stringify(resources)).not.toContain(
      'LocksAppCloudFormationExecutionRole',
    );
    expect(JSON.stringify(resources)).not.toContain('LocksAppDeployRole');
    expect(JSON.stringify(resources)).not.toContain(
      'policy/LocksCdkExecutionPolicy',
    );
    expect(JSON.stringify(resources)).not.toContain(
      'policy/LocksCdkIamExecutionPolicy',
    );
  });

  it('keeps bootstrap execution limited to foundation lifecycle', () => {
    const policies = managedPolicyStatements(template);
    const statements = [
      ...policies.LocksCdkExecutionPolicy,
      ...policies.LocksCdkIamExecutionPolicy,
    ];
    const actions = statements.flatMap(({ Action }) => toArray(Action));
    const serialized = JSON.stringify(statements);

    for (const service of [
      'apigateway:',
      'cloudfront:',
      'cognito-idp:',
      'dynamodb:',
      'scheduler:',
    ]) {
      expect(actions.some((action) => action.startsWith(service))).toBe(false);
    }
    expect(serialized).not.toContain('LocksAppStack-*');
    expect(serialized).toContain('LocksGitHubOidcStack-*');
  });

  it('conditions every managed-policy attachment on an allowlist', () => {
    const statements = Object.values(managedPolicyStatements(template)).flat();
    const attachmentStatements = statements.filter(({ Action }) =>
      toArray(Action).some((action) =>
        [
          'iam:AttachRolePolicy',
          'iam:DetachRolePolicy',
          'iam:AttachUserPolicy',
          'iam:DetachUserPolicy',
        ].includes(action),
      ),
    );

    expect(attachmentStatements.length).toBeGreaterThan(0);
    for (const statement of attachmentStatements) {
      expect(statement.Condition?.StringEquals?.['iam:PolicyARN']).toBeDefined();
    }
  });

  it('cannot write inline policies to execution or bootstrap roles', () => {
    const statements = Object.values(managedPolicyStatements(template)).flat();
    const inlinePolicyResources = statements
      .filter(({ Action }) =>
        toArray(Action).includes('iam:PutRolePolicy'),
      )
      .flatMap(({ Resource }) => toArray(Resource));
    const serialized = JSON.stringify(inlinePolicyResources);

    expect(serialized).not.toContain(
      'LocksAppCloudFormationExecutionRole',
    );
    expect(serialized).not.toContain('cdk-hnb659fds-cfn-exec-role');
  });

  it('limits the runtime boundary to application data and logs', () => {
    const statements =
      managedPolicyStatements(template).LocksAppRuntimeBoundary;
    const actions = statements.flatMap(({ Action }) => toArray(Action));
    const resources = statements.flatMap(({ Resource }) => toArray(Resource));

    expect(actions.some((action) => action.startsWith('iam:'))).toBe(false);
    expect(actions.sort()).toEqual([
      'dynamodb:BatchGetItem',
      'dynamodb:ConditionCheckItem',
      'dynamodb:DescribeTable',
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:Query',
      'dynamodb:Scan',
      'dynamodb:TransactWriteItems',
      'dynamodb:UpdateItem',
      'lambda:InvokeFunction',
      'logs:CreateLogGroup',
      'logs:CreateLogStream',
      'logs:PutLogEvents',
      's3:DeleteObject',
      's3:DeleteObjectVersion',
      's3:GetBucketPolicy',
      's3:ListBucket',
      's3:ListBucketVersions',
      's3:PutBucketPolicy',
      'ssm:GetParameter',
    ]);
    expect(resources).toEqual(
      expect.arrayContaining([
        'arn:aws:dynamodb:us-east-1:580956784928:table/locks',
        'arn:aws:ssm:us-east-1:580956784928:parameter/locks/odds-api-key',
        'arn:aws:ssm:us-east-1:580956784928:parameter/locks/incomplete-picks-api-key',
        'arn:aws:s3:::locks-580956784928-us-east-1-site',
        'arn:aws:s3:::locks-580956784928-us-east-1-site/*',
        'arn:aws:logs:us-east-1:580956784928:log-group:/aws/lambda/LocksAppStack-*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-*',
      ]),
    );
    expect(resources.every((resource) => resource !== '*')).toBe(true);
  });

  it('creates a coding-agent-only application publishing role', () => {
    const publishRole = roleByName(template, 'LocksAppPublishRole');
    const trust = JSON.stringify(
      publishRole.Properties.AssumeRolePolicyDocument,
    );
    const statements = inlineRoleStatements(template, 'LocksAppPublishRole');
    const actions = statements.flatMap(({ Action }) => toArray(Action));
    const scopedResources = statements
      .filter(({ Action }) => !toArray(Action).includes('sts:GetCallerIdentity'))
      .flatMap(({ Resource }) => toArray(Resource));

    expect(publishRole.Properties.Description).toBe(
      'Publishes the Locks static site and seeds application data',
    );
    expect(trust).toContain(
      'arn:aws:iam::580956784928:user/coding-agent',
    );
    expect(publishRole.DependsOn).toContain(
      'CdkIamExecutionPolicy109909DF',
    );
    expect(actions).toEqual(
      expect.arrayContaining([
        'cloudformation:DescribeStacks',
        'cloudfront:CreateInvalidation',
        'dynamodb:PutItem',
        'dynamodb:DeleteItem',
        'dynamodb:Query',
        'dynamodb:GetItem',
        's3:DeleteObject',
        's3:ListBucket',
        's3:PutObject',
        'ssm:PutParameter',
        'ssm:GetParameter',
        'ssm:DeleteParameter',
        'lambda:InvokeFunction',
        'lambda:GetFunction',
        'lambda:GetFunctionConfiguration',
        'sts:GetCallerIdentity',
      ]),
    );
    expect(scopedResources.every((resource) => resource !== '*')).toBe(true);
    expect(scopedResources).toEqual(
      expect.arrayContaining([
        'arn:aws:cloudformation:us-east-1:580956784928:stack/LocksAppStack/*',
        'arn:aws:cloudfront::580956784928:distribution/*',
        'arn:aws:dynamodb:us-east-1:580956784928:table/locks',
        'arn:aws:dynamodb:us-east-1:580956784928:table/locks/index/*',
        'arn:aws:s3:::locks-580956784928-us-east-1-site',
        'arn:aws:s3:::locks-580956784928-us-east-1-site/*',
        'arn:aws:ssm:us-east-1:580956784928:parameter/locks/odds-api-key',
        'arn:aws:ssm:us-east-1:580956784928:parameter/locks/incomplete-picks-api-key',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-SyncOddsFunction*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-SubmitPickFunction*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-GradeGamesFunction*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-RemindIncompleteFunction*',
        'arn:aws:cognito-idp:us-east-1:580956784928:userpool/*',
]),
    );
    template.hasOutput('AppPublishRoleArn', {});
  });

  it('grants LocksAppPublishRole scoped operator Lambda invoke', () => {
    const statements = inlineRoleStatements(template, 'LocksAppPublishRole');
    const syncOdds = statements.find(({ Sid }) => Sid === 'OperatorLambdaInvoke');
    expect(syncOdds).toMatchObject({
      Sid: 'OperatorLambdaInvoke',
      Action: expect.arrayContaining([
        'lambda:InvokeFunction',
        'lambda:GetFunction',
        'lambda:GetFunctionConfiguration',
      ]),
      Resource: expect.arrayContaining([
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-SyncOddsFunction*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-SubmitPickFunction*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-GradeGamesFunction*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-RemindIncompleteFunction*',
      ]),
    });
  });

  it('grants LocksAppPublishRole scoped Odds API key SSM write', () => {
    const statements = inlineRoleStatements(template, 'LocksAppPublishRole');
    const oddsKey = statements.find(({ Sid }) => Sid === 'OddsApiKeyWrite');
    expect(oddsKey).toMatchObject({
      Sid: 'OddsApiKeyWrite',
      Action: expect.arrayContaining([
        'ssm:PutParameter',
        'ssm:GetParameter',
        'ssm:DeleteParameter',
      ]),
      Resource: 'arn:aws:ssm:us-east-1:580956784928:parameter/locks/odds-api-key',
    });
  });

  it('grants LocksAppPublishRole scoped incomplete-picks API key SSM write', () => {
    const statements = inlineRoleStatements(template, 'LocksAppPublishRole');
    const reminderKey = statements.find(
      ({ Sid }) => Sid === 'IncompletePicksApiKeyWrite',
    );
    expect(reminderKey).toMatchObject({
      Sid: 'IncompletePicksApiKeyWrite',
      Action: expect.arrayContaining([
        'ssm:PutParameter',
        'ssm:GetParameter',
        'ssm:DeleteParameter',
      ]),
      Resource:
        'arn:aws:ssm:us-east-1:580956784928:parameter/locks/incomplete-picks-api-key',
    });
  });

  it('grants scoped Cognito user ops on the app publish role', () => {
    const statements = inlineRoleStatements(template, 'LocksAppPublishRole');
    const cognitoStatement = statements.find(({ Sid }) => Sid === 'CognitoUserOps');
    const actions = statements.flatMap(({ Action }) => toArray(Action));

    expect(cognitoStatement).toBeDefined();
    expect(cognitoStatement).toMatchObject({
      Effect: 'Allow',
      Sid: 'CognitoUserOps',
      Action: expect.arrayContaining([
        'cognito-idp:AdminCreateUser',
        'cognito-idp:AdminGetUser',
        'cognito-idp:ListUsers',
        'cognito-idp:AdminDisableUser',
        'cognito-idp:AdminEnableUser',
        'cognito-idp:AdminSetUserPassword',
        'cognito-idp:AdminResetUserPassword',
      ]),
      Resource:
        'arn:aws:cognito-idp:us-east-1:580956784928:userpool/*',
    });
    expect(toArray(cognitoStatement!.Action).sort()).toEqual([
      'cognito-idp:AdminCreateUser',
      'cognito-idp:AdminDisableUser',
      'cognito-idp:AdminEnableUser',
      'cognito-idp:AdminGetUser',
      'cognito-idp:AdminResetUserPassword',
      'cognito-idp:AdminSetUserPassword',
      'cognito-idp:ListUsers',
    ]);
    expect(actions).not.toContain('cognito-idp:AdminDeleteUser');
    expect(actions).not.toContain('cognito-idp:CreateUserPool');
    expect(actions).not.toContain('cognito-idp:DeleteUserPool');
    expect(toArray(cognitoStatement!.Resource)).not.toContain('*');
  });

  it('creates a coding-agent read policy for live verification', () => {
    const policies = managedPolicyStatements(template);
    const statements = policies.LocksCodingAgentReadPolicy;
    const resources = template.findResources('AWS::IAM::ManagedPolicy');
    const policyResource = Object.values(resources).find(
      (resource) =>
        resource.Properties.ManagedPolicyName === 'LocksCodingAgentReadPolicy',
    );

    expect(statements).toBeDefined();
    const actions = statements.flatMap(({ Action }) => toArray(Action));
    expect(actions).toContain('dynamodb:GetItem');
    expect(actions).toContain('dynamodb:Query');
    expect(actions).toContain('cloudformation:DescribeStacks');
    expect(actions).toContain('cloudformation:DescribeStackResources');
    expect(actions).toContain('scheduler:GetSchedule');
    expect(actions).toContain('scheduler:ListSchedules');
    expect(actions).toContain('lambda:GetFunctionConfiguration');
    expect(actions).toContain('logs:FilterLogEvents');
    expect(actions).toContain('sts:AssumeRole');
    expect(actions).toContain('iam:ListAttachedUserPolicies');

    const policyResources = statements.flatMap(({ Resource }) =>
      toArray(Resource),
    );
    expect(policyResources).toContain(
      'arn:aws:dynamodb:us-east-1:580956784928:table/locks',
    );
    expect(policyResources).toEqual(
      expect.arrayContaining([
        'arn:aws:iam::580956784928:role/LocksAppDeployRole',
        'arn:aws:iam::580956784928:role/LocksAppPublishRole',
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-deploy-role-580956784928-us-east-1',
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-file-publishing-role-580956784928-us-east-1',
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-image-publishing-role-580956784928-us-east-1',
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-lookup-role-580956784928-us-east-1',
        'arn:aws:iam::580956784928:user/coding-agent',
        'arn:aws:scheduler:us-east-1:580956784928:schedule-group/locks',
        'arn:aws:scheduler:us-east-1:580956784928:schedule/locks/*',
        'arn:aws:lambda:us-east-1:580956784928:function:LocksAppStack-*',
        'arn:aws:logs:us-east-1:580956784928:log-group:/aws/lambda/LocksAppStack-*',
      ]),
    );
    // Account-scoped list APIs (scheduler/lambda list) legitimately use '*'.
    expect(policyResources.filter((resource) => resource === '*').length).toBe(
      2,
    );
    expect(policyResource?.Properties.Users).toEqual(['coding-agent']);

    const iamExecutionStatements =
      policies.LocksCdkIamExecutionPolicy;
    expect(
      iamExecutionStatements.find(({ Action }) =>
        toArray(Action).includes('iam:CreatePolicy'),
      )?.Resource,
    ).toContain(
      'arn:aws:iam::580956784928:policy/LocksCodingAgentReadPolicy',
    );
    expect(
      iamExecutionStatements.find(({ Action }) =>
        toArray(Action).includes('iam:AttachUserPolicy'),
      ),
    ).toMatchObject({
      Resource: 'arn:aws:iam::580956784928:user/coding-agent',
      Condition: {
        StringEquals: {
          'iam:PolicyARN':
            'arn:aws:iam::580956784928:policy/LocksCodingAgentReadPolicy',
        },
      },
    });

    template.hasOutput('CodingAgentReadPolicyArn', {});
  });

});

describe('LocksPreviewIdentityStack', () => {
  const app = new App();
  const oidc = new LocksGitHubOidcStack(app, 'LocksGitHubOidcStack', {
    env: TARGET_ENV,
  });
  const previewIdentity = new LocksPreviewIdentityStack(
    app,
    'LocksPreviewIdentityStack',
    {
      env: TARGET_ENV,
      gitHubProvider: oidc.gitHubProvider,
    },
  );
  previewIdentity.addStackDependency(oidc);
  const template = Template.fromStack(previewIdentity);

  it('follows the OIDC stack so the execution policy update finishes first', () => {
    expect(
      previewIdentity.dependencies.map((dependency) => dependency.stackName),
    ).toContain('LocksGitHubOidcStack');
  });

  it('trusts the preview GitHub environment without granting the production table', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'LocksPreviewGitHubRole',
      AssumeRolePolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:sub':
                  'repo:kenneth-huebsch@25780362/locks@1317783805:environment:preview',
              },
            },
          }),
        ]),
      },
    });
    const json = JSON.stringify(template.toJSON());
    expect(json).toContain('table/locks-preview');
    expect(json).toContain('stack/LocksPreviewStack/*');
    expect(json).not.toContain('table/locks"');
    expect(json).not.toContain('table/locks/');
  });

  it('matches the production deploy role path for bootstrap, assets, and destroy', () => {
    const statements = inlineRoleStatements(template, 'LocksPreviewDeployRole');
    const actions = statements.flatMap(({ Action }) => toArray(Action));
    const version = statements.find(({ Sid }) => Sid === 'ReadBootstrapVersion');
    const assets = statements.find(({ Sid }) => Sid === 'ReadBootstrap');
    const assume = statements.find(({ Sid }) => Sid === 'AssumePublishAndLookup');
    const deleteStack = statements.find(({ Action }) =>
      toArray(Action).includes('cloudformation:DeleteStack'),
    );
    const createChangeSet = statements.find(({ Action }) =>
      toArray(Action).includes('cloudformation:CreateChangeSet'),
    );
    const passRole = statements.find(({ Action }) =>
      toArray(Action).includes('iam:PassRole'),
    );

    expect(version).toMatchObject({
      Action: ['ssm:GetParameter', 'ssm:GetParameters'],
      Resource:
        'arn:aws:ssm:us-east-1:580956784928:parameter/cdk-bootstrap/hnb659fds/version',
    });
    expect(assets).toBeDefined();
    expect(assume).toBeDefined();
    if (!assets || !assume) {
      return;
    }
    expect(toArray(assets.Resource)).toEqual(
      expect.arrayContaining([
        'arn:aws:s3:::cdk-hnb659fds-assets-580956784928-us-east-1',
        'arn:aws:s3:::cdk-hnb659fds-assets-580956784928-us-east-1/*',
      ]),
    );
    expect(toArray(assume.Resource)).toEqual(
      expect.arrayContaining([
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-file-publishing-role-580956784928-us-east-1',
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-image-publishing-role-580956784928-us-east-1',
        'arn:aws:iam::580956784928:role/cdk-hnb659fds-lookup-role-580956784928-us-east-1',
      ]),
    );
    expect(deleteStack?.Condition).toBeUndefined();
    expect(createChangeSet).toMatchObject({
      Condition: {
        StringEquals: {
          'cloudformation:RoleArn':
            'arn:aws:iam::580956784928:role/LocksPreviewCloudFormationExecutionRole',
        },
      },
    });
    expect(passRole).toMatchObject({
      Resource:
        'arn:aws:iam::580956784928:role/LocksPreviewCloudFormationExecutionRole',
      Condition: {
        StringEquals: {
          'iam:PassedToService': 'cloudformation.amazonaws.com',
        },
      },
    });
    expect(actions).toEqual(
      expect.arrayContaining([
        'sts:GetCallerIdentity',
        'cloudformation:ExecuteChangeSet',
        'cloudformation:UpdateStack',
      ]),
    );

    const execution = managedPolicyStatements(template);
    expect(
      execution.LocksPreviewCloudFormationExecutionPolicy.flatMap(({ Action }) =>
        toArray(Action),
      ),
    ).toEqual(
      expect.arrayContaining([
        'lambda:InvokeFunction',
        'cloudfront:ListTagsForResource',
        's3:GetObject',
        'apigateway:POST',
        'cognito-idp:CreateUserPool',
        'cognito-idp:CreateUserPoolDomain',
        'dynamodb:CreateTable',
        'logs:CreateLogGroup',
      ]),
    );
    expect(
      execution.LocksPreviewIamExecutionPolicy.flatMap(({ Action }) =>
        toArray(Action),
      ),
    ).toContain('iam:ListRolePolicies');
    expect(
      execution.LocksPreviewRuntimeBoundary.flatMap(({ Action }) =>
        toArray(Action),
      ),
    ).toEqual(
      expect.arrayContaining([
        's3:ListBucketVersions',
        's3:DeleteObjectVersion',
        'dynamodb:DeleteItem',
        'dynamodb:PutItem',
      ]),
    );

    const github = inlineRoleStatements(template, 'LocksPreviewGitHubRole');
    expect(github.flatMap(({ Action }) => toArray(Action))).toEqual(
      expect.arrayContaining([
        'sts:AssumeRole',
        'dynamodb:PutItem',
        'cognito-idp:AdminCreateUser',
        'cognito-idp:UpdateUserPoolClient',
        's3:PutObject',
        'cloudfront:CreateInvalidation',
      ]),
    );
  });

  it('keeps the preview policies within the IAM size limit', () => {
    const policies = managedPolicyStatements(template);
    expect(Object.keys(policies).sort()).toEqual([
      'LocksPreviewCloudFormationExecutionPolicy',
      'LocksPreviewIamExecutionPolicy',
      'LocksPreviewRuntimeBoundary',
    ]);
    for (const statements of Object.values(policies)) {
      expect(
        JSON.stringify({ Version: '2012-10-17', Statement: statements }).length,
      ).toBeLessThanOrEqual(5_500);
    }
  });
});

interface PolicyStatementDocument {
  Action: string | string[];
  Condition?: Record<string, Record<string, string | string[]>>;
  Effect: string;
  Resource: string | string[];
  Sid?: string;
}

interface RoleResource {
  DependsOn?: string[];
  Properties: {
    AssumeRolePolicyDocument: object;
    Description?: string;
    Policies?: Array<{
      PolicyDocument: {
        Statement: PolicyStatementDocument[];
      };
    }>;
    RoleName: string;
  };
}

function managedPolicyStatements(
  template: Template,
): Record<string, PolicyStatementDocument[]> {
  const policies = template.findResources('AWS::IAM::ManagedPolicy');
  return Object.fromEntries(
    Object.values(policies).map((policy) => {
      const typedPolicy = policy as {
        Properties: {
          ManagedPolicyName: string;
          PolicyDocument: {
            Statement: PolicyStatementDocument[];
          };
        };
      };
      return [
        typedPolicy.Properties.ManagedPolicyName,
        typedPolicy.Properties.PolicyDocument.Statement,
      ];
    }),
  );
}

function appExecutionStatements(
  template: Template,
): PolicyStatementDocument[] {
  const policies = managedPolicyStatements(template);
  return [
    ...policies.LocksAppCloudFormationExecutionPolicy,
    ...policies.LocksAppIamExecutionPolicy,
  ];
}

function toArray(value: string | string[]): string[] {
  return Array.isArray(value) ? value : [value];
}

function roleByName(template: Template, roleName: string): RoleResource {
  const roles = Object.values(
    template.findResources('AWS::IAM::Role'),
  ) as RoleResource[];
  const role = roles.find(
    ({ Properties }) => Properties.RoleName === roleName,
  );
  expect(role).toBeDefined();
  return role!;
}

function inlineRoleStatements(
  template: Template,
  roleName: string,
): PolicyStatementDocument[] {
  const roles = template.findResources('AWS::IAM::Role');
  const roleEntry = Object.entries(roles).find(
    ([, role]) => role.Properties.RoleName === roleName,
  );
  expect(roleEntry).toBeDefined();
  const [logicalId, role] = roleEntry!;
  const embeddedStatements = (
    (role as RoleResource).Properties.Policies ?? []
  ).flatMap(
    ({ PolicyDocument }) => PolicyDocument.Statement,
  );
  const attachedStatements = Object.values(
    template.findResources('AWS::IAM::Policy'),
  )
    .filter(({ Properties }) =>
      (Properties.Roles ?? []).some(
        (attachedRole: object | string) =>
          attachedRole === roleName ||
          JSON.stringify(attachedRole) ===
            JSON.stringify({ Ref: logicalId }),
      ),
    )
    .flatMap(
      ({ Properties }) =>
        Properties.PolicyDocument.Statement as PolicyStatementDocument[],
    );
  return [...embeddedStatements, ...attachedStatements];
}
