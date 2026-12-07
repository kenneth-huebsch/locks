import {
  CfnOutput,
  CfnResource,
  DefaultStackSynthesizer,
  Duration,
  PermissionsBoundary,
  RemovalPolicy,
  Stack,
  Tags,
  type StackProps,
} from 'aws-cdk-lib';
import {
  HttpApi,
  HttpMethod,
  HttpNoneAuthorizer,
} from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import {
  Certificate,
  CertificateValidation,
} from 'aws-cdk-lib/aws-certificatemanager';
import {
  AllowedMethods,
  CachePolicy,
  Distribution,
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  OriginRequestPolicy,
  ResponseHeadersPolicy,
  ViewerProtocolPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import {
  HttpOrigin,
  S3BucketOrigin,
} from 'aws-cdk-lib/aws-cloudfront-origins';
import {
  CfnUserPoolUser,
  OAuthScope,
  UserPool,
  UserPoolClientIdentityProvider,
} from 'aws-cdk-lib/aws-cognito';
import {
  AttributeType,
  BillingMode,
  ProjectionType,
  Table,
  TableEncryption,
} from 'aws-cdk-lib/aws-dynamodb';
import {
  ManagedPolicy,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import { Architecture, Runtime } from 'aws-cdk-lib/aws-lambda';
import { NodejsFunction, type NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs';
import { LogGroup, RetentionDays } from 'aws-cdk-lib/aws-logs';
import {
  BlockPublicAccess,
  Bucket,
  BucketEncryption,
} from 'aws-cdk-lib/aws-s3';
import {
  ARecord,
  HostedZone,
  RecordTarget,
} from 'aws-cdk-lib/aws-route53';
import { CloudFrontTarget } from 'aws-cdk-lib/aws-route53-targets';
import {
  CfnSchedule,
  CfnScheduleGroup,
} from 'aws-cdk-lib/aws-scheduler';
import type { Construct } from 'constructs';
import {
  APP_DEPLOY_ROLE_NAME,
  APP_EXECUTION_ROLE_NAME,
  APP_RUNTIME_BOUNDARY_NAME,
  PREVIEW_BUCKET_NAME,
  PREVIEW_DEPLOY_ROLE_NAME,
  PREVIEW_EXECUTION_ROLE_NAME,
  PREVIEW_RUNTIME_BOUNDARY_NAME,
  PREVIEW_TABLE_NAME,
  TARGET_ACCOUNT,
  TARGET_REGION,
  assertTargetEnvironment,
} from './github-oidc-stack.js';

const INVITED_EMAIL = 'kenneth.huebsch@gmail.com';
const CUSTOM_DOMAIN_NAME = 'locks.inov8.cc';
const HOSTED_ZONE_ID = 'Z0077616YT47LAXJAQQ6';
const HOSTED_ZONE_NAME = 'inov8.cc';

export interface LocksAppStackProps extends StackProps {
  /** Production is the default. Preview is a separate stack with its own names. */
  stage?: 'production' | 'preview';
}

export class LocksAppStack extends Stack {
  constructor(scope: Construct, id: string, props: LocksAppStackProps = {}) {
    const { stage = 'production', ...stackProps } = props;
    const preview = stage === 'preview';
    super(scope, id, {
      ...stackProps,
      permissionsBoundary: PermissionsBoundary.fromArn(
        `arn:aws:iam::${TARGET_ACCOUNT}:policy/${preview ? PREVIEW_RUNTIME_BOUNDARY_NAME : APP_RUNTIME_BOUNDARY_NAME}`,
      ),
      synthesizer: new DefaultStackSynthesizer({
        deployRoleArn:
          `arn:aws:iam::${TARGET_ACCOUNT}:role/${preview ? PREVIEW_DEPLOY_ROLE_NAME : APP_DEPLOY_ROLE_NAME}`,
        cloudFormationExecutionRole:
          `arn:aws:iam::${TARGET_ACCOUNT}:role/${preview ? PREVIEW_EXECUTION_ROLE_NAME : APP_EXECUTION_ROLE_NAME}`,
      }),
    });
    assertTargetEnvironment(this);
    if (preview) {
      Tags.of(this).add('locks:stage', 'preview');
    }

    const table = new Table(this, 'Table', {
      tableName: preview ? PREVIEW_TABLE_NAME : 'locks',
      partitionKey: { name: 'PK', type: AttributeType.STRING },
      sortKey: { name: 'SK', type: AttributeType.STRING },
      billingMode: BillingMode.PAY_PER_REQUEST,
      encryption: TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });

    table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
      projectionType: ProjectionType.ALL,
    });
    const appEnvironment = (): { TABLE_NAME: string; LOCKS_STAGE?: string } => ({
      TABLE_NAME: table.tableName,
      ...(preview ? { LOCKS_STAGE: 'preview' } : {}),
    });
    const previewFunctionLogs = (
      id: string,
    ): Pick<NodejsFunctionProps, 'logGroup'> => {
      if (!preview) {
        return {};
      }
      return {
        logGroup: new LogGroup(this, `${id}LogGroup`, {
          logGroupName: `/aws/lambda/LocksPreviewStack-${id}`,
          retention: RetentionDays.TWO_WEEKS,
          removalPolicy: RemovalPolicy.DESTROY,
        }),
      };
    };
    const newAppFunction = (id: string, props: NodejsFunctionProps) =>
      new NodejsFunction(this, id, {
        ...props,
        ...previewFunctionLogs(id),
      });

    const currentWeekFunction = newAppFunction(
      'CurrentWeekFunction',
      {
        entry: 'backend/functions/current-week.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(10),
        memorySize: 256,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );
    // grantReadData includes base-table and GSI reads (GSI1 picks query).
    table.grantReadData(currentWeekFunction);

    const standingsFunction = newAppFunction('StandingsFunction', {
      entry: 'backend/functions/standings.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(10),
      memorySize: 256,
      environment: appEnvironment(),
      bundling: {
        minify: true,
        sourceMap: true,
      },
    });
    table.grantReadData(standingsFunction);

    const playoffsFunction = newAppFunction('PlayoffsFunction', {
      entry: 'backend/functions/playoffs.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(10),
      memorySize: 256,
      environment: appEnvironment(),
      bundling: {
        minify: true,
        sourceMap: true,
      },
    });
    table.grantReadData(playoffsFunction);

    const incompletePicksFunctionRole = new Role(
      this,
      'IncompletePicksFunctionRole',
      {
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
        description: 'Execution role for incomplete-picks reminder API',
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName(
            'service-role/AWSLambdaBasicExecutionRole',
          ),
        ],
      },
    );
    incompletePicksFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: ['dynamodb:GetItem'],
        resources: [table.tableArn],
      }),
    );
    if (!preview) {
      incompletePicksFunctionRole.addToPolicy(
        new PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [
            `arn:aws:ssm:${TARGET_REGION}:${TARGET_ACCOUNT}:parameter/locks/incomplete-picks-api-key`,
          ],
        }),
      );
    }

    const incompletePicksFunction = newAppFunction(
      'IncompletePicksFunction',
      {
        entry: 'backend/functions/incomplete-picks.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(10),
        memorySize: 256,
        role: incompletePicksFunctionRole,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );

    const userPool = new UserPool(this, 'UserPoolV2', {
      userPoolName: preview ? 'locks-preview' : 'locks',
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      // Username case sensitivity is create-time only. CloudFormation rejects
      // in-place UsernameConfiguration updates, so this pool uses construct id
      // UserPoolV2 to replace the original pool. RemovalPolicy.DESTROY wipes
      // users; migrate users/subs after AWS apply.
      signInCaseSensitive: false,
      standardAttributes: {
        email: { required: true, mutable: false },
      },
      passwordPolicy: {
        minLength: 12,
        requireDigits: true,
        requireLowercase: true,
        requireSymbols: true,
        requireUppercase: true,
      },
      removalPolicy: RemovalPolicy.DESTROY,
    });
    // Cognito domain prefixes are globally unique per region and cannot move
    // between pools while the old domain still exists. Replacement uses a new
    // prefix; the old locks-${TARGET_ACCOUNT} domain is destroyed with UserPool.
    const userPoolDomain = userPool.addDomain('ManagedLoginDomain', {
      cognitoDomain: {
        domainPrefix: preview
          ? `locks-preview-${TARGET_ACCOUNT}`
          : `locks-app-${TARGET_ACCOUNT}`,
      },
    });
    if (!preview) {
      new CfnUserPoolUser(this, 'InvitedUser', {
        userPoolId: userPool.userPoolId,
        username: INVITED_EMAIL,
        desiredDeliveryMediums: ['EMAIL'],
        userAttributes: [
          { name: 'email', value: INVITED_EMAIL },
          { name: 'email_verified', value: 'true' },
        ],
      });
    }

    const httpApi = new HttpApi(this, 'HttpApi', {
      apiName: preview ? 'locks-preview' : 'locks',
      createDefaultStage: true,
    });

    const siteBucket = new Bucket(this, 'SiteBucket', {
      bucketName: preview
        ? PREVIEW_BUCKET_NAME
        : `locks-${TARGET_ACCOUNT}-${TARGET_REGION}-site`,
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      autoDeleteObjects: true,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const hostedZone = preview
      ? undefined
      : HostedZone.fromHostedZoneAttributes(this, 'HostedZone', {
          hostedZoneId: HOSTED_ZONE_ID,
          zoneName: HOSTED_ZONE_NAME,
        });
    const certificate = preview
      ? undefined
      : new Certificate(this, 'SiteCertificate', {
          domainName: CUSTOM_DOMAIN_NAME,
          validation: CertificateValidation.fromDns(hostedZone!),
        });

    const spaRewrite = new CloudFrontFunction(this, 'SpaRewrite', {
      runtime: FunctionRuntime.JS_2_0,
      code: FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  if (request.uri.endsWith('/')) {
    request.uri += 'index.html';
  } else if (!request.uri.includes('.')) {
    request.uri = '/index.html';
  }
  return request;
}`),
    });

    const siteOrigin = S3BucketOrigin.withOriginAccessControl(siteBucket);
    const distribution = new Distribution(this, 'Distribution', {
      ...(preview || !certificate
        ? {}
        : { certificate, domainNames: [CUSTOM_DOMAIN_NAME] }),
      defaultRootObject: 'index.html',
      defaultBehavior: {
        origin: siteOrigin,
        viewerProtocolPolicy: ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [
          {
            eventType: FunctionEventType.VIEWER_REQUEST,
            function: spaRewrite,
          },
        ],
      },
      additionalBehaviors: {
        'api/*': {
          origin: new HttpOrigin(
            `${httpApi.apiId}.execute-api.${this.region}.${this.urlSuffix}`,
          ),
          allowedMethods: AllowedMethods.ALLOW_ALL,
          cachePolicy: CachePolicy.CACHING_DISABLED,
          originRequestPolicy:
            OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
        },
        'sw.js': {
          origin: siteOrigin,
          viewerProtocolPolicy: ViewerProtocolPolicy.HTTPS_ONLY,
          cachePolicy: CachePolicy.CACHING_DISABLED,
        },
      },
    });
    if (!preview && hostedZone) {
      new ARecord(this, 'SiteAliasRecord', {
        zone: hostedZone,
        recordName: CUSTOM_DOMAIN_NAME,
        target: RecordTarget.fromAlias(new CloudFrontTarget(distribution)),
      });
    }

    const siteUrl = preview ? 'https://localhost' : `https://${CUSTOM_DOMAIN_NAME}`;
    const cloudFrontSiteUrl = `https://${distribution.distributionDomainName}`;
    const userPoolClient = userPool.addClient('WebClient', {
      userPoolClientName: 'locks-web',
      authFlows: {
        userSrp: true,
      },
      generateSecret: false,
      // Default is 30 days. A year covers a season without monthly re-logins.
      refreshTokenValidity: Duration.days(365),
      supportedIdentityProviders: [
        UserPoolClientIdentityProvider.COGNITO,
      ],
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [OAuthScope.OPENID, OAuthScope.EMAIL],
        callbackUrls: [siteUrl, cloudFrontSiteUrl],
        logoutUrls: [siteUrl, cloudFrontSiteUrl],
      },
    });
    const authorizer = new HttpJwtAuthorizer(
      'CognitoAuthorizer',
      userPool.userPoolProviderUrl,
      {
        jwtAudience: [userPoolClient.userPoolClientId],
        identitySource: ['$request.header.Authorization'],
      },
    );
    httpApi.addRoutes({
      path: '/api/week/current',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'CurrentWeekIntegration',
        currentWeekFunction,
      ),
      authorizer,
    });
    httpApi.addRoutes({
      path: '/api/weeks',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'WeeksIntegration',
        currentWeekFunction,
      ),
      authorizer,
    });
    httpApi.addRoutes({
      path: '/api/week/{seasonWeek}',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'SelectedWeekIntegration',
        currentWeekFunction,
      ),
      authorizer,
    });

    httpApi.addRoutes({
      path: '/api/standings',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'StandingsIntegration',
        standingsFunction,
      ),
      authorizer,
    });
    httpApi.addRoutes({
      path: '/api/playoffs',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'PlayoffsIntegration',
        playoffsFunction,
      ),
      authorizer,
    });
    httpApi.addRoutes({
      path: '/api/reminders/incomplete-picks',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'IncompletePicksIntegration',
        incompletePicksFunction,
      ),
      authorizer: new HttpNoneAuthorizer(),
    });

    const submitPickFunctionRole = new Role(this, 'SubmitPickFunctionRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: 'Execution role for authenticated pick submission',
      managedPolicies: [
        ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole',
        ),
      ],
    });
    submitPickFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: [
          // TransactWriteItems still requires the underlying item actions.
          'dynamodb:ConditionCheckItem',
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:TransactWriteItems',
        ],
        resources: [
          table.tableArn,
          // GSI attributes are written on the base table; keep index ARN for future queries.
          `${table.tableArn}/index/*`,
        ],
      }),
    );

    const submitPickFunction = newAppFunction('SubmitPickFunction', {
      entry: 'backend/functions/submit-pick.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(10),
      memorySize: 256,
      role: submitPickFunctionRole,
      environment: appEnvironment(),
      bundling: {
        minify: true,
        sourceMap: true,
      },
    });

    httpApi.addRoutes({
      path: '/api/picks',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration(
        'SubmitPickIntegration',
        submitPickFunction,
      ),
      authorizer,
    });

    const submitPlayoffPickFunctionRole = new Role(
      this,
      'SubmitPlayoffPickFunctionRole',
      {
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
        description: 'Execution role for authenticated playoff pick submission',
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName(
            'service-role/AWSLambdaBasicExecutionRole',
          ),
        ],
      },
    );
    submitPlayoffPickFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: [
          'dynamodb:ConditionCheckItem',
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:Query',
          'dynamodb:UpdateItem',
          'dynamodb:TransactWriteItems',
        ],
        resources: [table.tableArn, `${table.tableArn}/index/*`],
      }),
    );
    const submitPlayoffPickFunction = newAppFunction(
      'SubmitPlayoffPickFunction',
      {
        entry: 'backend/functions/submit-playoff-pick.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(10),
        memorySize: 256,
        role: submitPlayoffPickFunctionRole,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );
    httpApi.addRoutes({
      path: '/api/playoffs/picks',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration(
        'SubmitPlayoffPickIntegration',
        submitPlayoffPickFunction,
      ),
      authorizer,
    });

    const submitSurvivorPickFunctionRole = new Role(
      this,
      'SubmitSurvivorPickFunctionRole',
      {
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
        description: 'Execution role for authenticated survivor pick submission',
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName(
            'service-role/AWSLambdaBasicExecutionRole',
          ),
        ],
      },
    );
    submitSurvivorPickFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: [
          'dynamodb:ConditionCheckItem',
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:TransactWriteItems',
        ],
        resources: [table.tableArn, `${table.tableArn}/index/*`],
      }),
    );

    const submitSurvivorPickFunction = newAppFunction(
      'SubmitSurvivorPickFunction',
      {
        entry: 'backend/functions/submit-survivor-pick.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(10),
        memorySize: 256,
        role: submitSurvivorPickFunctionRole,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );

    httpApi.addRoutes({
      path: '/api/survivor/picks',
      methods: [HttpMethod.POST],
      integration: new HttpLambdaIntegration(
        'SubmitSurvivorPickIntegration',
        submitSurvivorPickFunction,
      ),
      authorizer,
    });

    const pushSubscriptionFunction = newAppFunction(
      'PushSubscriptionFunction',
      {
        entry: 'backend/functions/push-subscription.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(10),
        memorySize: 256,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );
    table.grantReadWriteData(pushSubscriptionFunction);

    const notifyPickFunction = newAppFunction('NotifyPickFunction', {
      entry: 'backend/functions/notify-pick.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(30),
      memorySize: 256,
      environment: appEnvironment(),
      bundling: {
        minify: true,
        sourceMap: true,
      },
    });
    table.grantReadWriteData(notifyPickFunction);
    notifyPickFunction.grantInvoke(submitPickFunction);
    submitPickFunction.addEnvironment(
      'NOTIFY_PICK_FUNCTION_NAME',
      notifyPickFunction.functionName,
    );

    const notifySurvivorPickFunction = newAppFunction(
      'NotifySurvivorPickFunction',
      {
        entry: 'backend/functions/notify-survivor-pick.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(30),
        memorySize: 256,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );
    table.grantReadWriteData(notifySurvivorPickFunction);
    notifySurvivorPickFunction.grantInvoke(submitSurvivorPickFunction);
    submitSurvivorPickFunction.addEnvironment(
      'NOTIFY_SURVIVOR_PICK_FUNCTION_NAME',
      notifySurvivorPickFunction.functionName,
    );

    const remindIncompleteFunctionRole = new Role(
      this,
      'RemindIncompleteFunctionRole',
      {
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
        description: 'Execution role for incomplete-picks push reminders',
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName(
            'service-role/AWSLambdaBasicExecutionRole',
          ),
        ],
      },
    );
    remindIncompleteFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: [
          'dynamodb:GetItem',
          'dynamodb:Query',
          'dynamodb:UpdateItem',
        ],
        resources: [table.tableArn],
      }),
    );

    const remindIncompleteFunction = newAppFunction(
      'RemindIncompleteFunction',
      {
        entry: 'backend/functions/remind-incomplete.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(30),
        memorySize: 256,
        role: remindIncompleteFunctionRole,
        environment: appEnvironment(),
        bundling: {
          minify: true,
          sourceMap: true,
        },
      },
    );

    httpApi.addRoutes({
      path: '/api/push/vapid',
      methods: [HttpMethod.GET],
      integration: new HttpLambdaIntegration(
        'PushVapidIntegration',
        pushSubscriptionFunction,
      ),
      authorizer,
    });
    httpApi.addRoutes({
      path: '/api/push/subscription',
      methods: [HttpMethod.PUT],
      integration: new HttpLambdaIntegration(
        'PushSubscriptionIntegration',
        pushSubscriptionFunction,
      ),
      authorizer,
    });

    const syncOddsFunctionRole = new Role(this, 'SyncOddsFunctionRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: 'Execution role for scheduled odds synchronization',
      managedPolicies: [
        ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole',
        ),
      ],
    });
    if (!preview) {
      syncOddsFunctionRole.addToPolicy(
        new PolicyStatement({
          actions: ['ssm:GetParameter'],
          resources: [
            `arn:aws:ssm:${TARGET_REGION}:${TARGET_ACCOUNT}:parameter/locks/odds-api-key`,
          ],
        }),
      );
    }
    syncOddsFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: [
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:Query',
          'dynamodb:UpdateItem',
        ],
        resources: [
          table.tableArn,
          `${table.tableArn}/index/*`,
        ],
      }),
    );

    const syncOddsFunction = newAppFunction('SyncOddsFunction', {
      entry: 'backend/functions/sync-odds.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(30),
      memorySize: 256,
      role: syncOddsFunctionRole,
      environment: {
        ...appEnvironment(),
        ODDS_API_ENABLED: preview ? 'false' : 'true',
        // Regular season NFL board (was americanfootball_nfl_preseason during dry run).
        ODDS_API_SPORT: 'americanfootball_nfl',
      },
      bundling: {
        minify: true,
        sourceMap: true,
      },
    });

    const gradeGamesFunctionRole = new Role(this, 'GradeGamesFunctionRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
      description: 'Execution role for scheduled score sync and pick grading',
      managedPolicies: [
        ManagedPolicy.fromAwsManagedPolicyName(
          'service-role/AWSLambdaBasicExecutionRole',
        ),
      ],
    });
    gradeGamesFunctionRole.addToPolicy(
      new PolicyStatement({
        actions: [
          'dynamodb:ConditionCheckItem',
          'dynamodb:GetItem',
          'dynamodb:PutItem',
          'dynamodb:Query',
          'dynamodb:TransactWriteItems',
          'dynamodb:UpdateItem',
        ],
        resources: [
          table.tableArn,
          `${table.tableArn}/index/*`,
        ],
      }),
    );

    const gradeGamesFunction = newAppFunction('GradeGamesFunction', {
      entry: 'backend/functions/grade-games.ts',
      handler: 'handler',
      runtime: Runtime.NODEJS_22_X,
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(30),
      memorySize: 256,
      role: gradeGamesFunctionRole,
      environment: {
        ...appEnvironment(),
        GRADE_GAMES_ENABLED: 'true',
      },
      bundling: {
        minify: true,
        sourceMap: true,
      },
    });

    if (preview) {
      const previewAdminFunction = newAppFunction('PreviewAdminFunction', {
        entry: 'backend/functions/preview-admin.ts',
        handler: 'handler',
        runtime: Runtime.NODEJS_22_X,
        architecture: Architecture.ARM_64,
        timeout: Duration.seconds(60),
        memorySize: 256,
        environment: appEnvironment(),
        bundling: { minify: true, sourceMap: true },
      });
      table.grantReadWriteData(previewAdminFunction);
      for (const [path, method, integrationId] of [
        ['/api/preview/clock', HttpMethod.GET, 'PreviewClockGet'],
        ['/api/preview/clock', HttpMethod.PUT, 'PreviewClockPut'],
        ['/api/preview/grade', HttpMethod.POST, 'PreviewGrade'],
        ['/api/preview/picks/reset', HttpMethod.POST, 'PreviewResetPicks'],
      ] as const) {
        httpApi.addRoutes({
          path,
          methods: [method],
          integration: new HttpLambdaIntegration(integrationId, previewAdminFunction),
          authorizer,
        });
      }
    }

    // Shared scheduler invoke role for sync-odds and grade-games (grantInvoke
    // below). Keep Description stable: AppIamExecutionPolicy does not grant
    // iam:UpdateRoleDescription (same footgun as LocksAppPublishRole).
    if (!preview) {
    const schedulerInvokeRole = new Role(this, 'SyncOddsSchedulerInvokeRole', {
      assumedBy: new ServicePrincipal('scheduler.amazonaws.com'),
      description: 'Allows EventBridge Scheduler to invoke sync-odds',
    });
    syncOddsFunction.grantInvoke(schedulerInvokeRole);
    gradeGamesFunction.grantInvoke(schedulerInvokeRole);
    remindIncompleteFunction.grantInvoke(schedulerInvokeRole);

    new CfnScheduleGroup(this, 'ScheduledFunctionsGroup', {
      name: 'locks',
    });

    // Preseason mini-season schedules use America/New_York so kickoff windows
    // stay stable across daylight-saving changes.
    const syncOddsScheduleProps = {
      groupName: 'locks',
      flexibleTimeWindow: { mode: 'OFF' },
      state: 'ENABLED',
      target: {
        arn: syncOddsFunction.functionArn,
        roleArn: schedulerInvokeRole.roleArn,
        retryPolicy: {
          maximumRetryAttempts: 2,
        },
      },
    } as const;

    const syncTimezone = 'America/New_York';
    new CfnSchedule(this, 'SyncOddsTuesdayAdvanceSchedule', {
      name: 'sync-odds-tuesday-advance',
      scheduleExpression: 'cron(0 2 ? * TUE *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Advance competition week and sync odds (Tue 2am ET)',
      ...syncOddsScheduleProps,
      target: {
        ...syncOddsScheduleProps.target,
        input:
          '{"advanceWeek":true,"advanceToken":"<aws.scheduler.scheduled-time>"}',
      },
    });
    new CfnSchedule(this, 'SyncOddsThursdaySchedule', {
      name: 'sync-odds-thursday',
      scheduleExpression: 'cron(0 17 ? * THU *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Thursday NFL odds sync (5pm ET)',
      ...syncOddsScheduleProps,
    });
    new CfnSchedule(this, 'SyncOddsSundayMorningSchedule', {
      name: 'sync-odds-sunday-morning',
      scheduleExpression: 'cron(0 8 ? * SUN *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Sunday morning NFL odds sync (8am ET)',
      ...syncOddsScheduleProps,
    });
    new CfnSchedule(this, 'SyncOddsSundayMiddaySchedule', {
      name: 'sync-odds-sunday-midday',
      scheduleExpression: 'cron(30 12 ? * SUN *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Sunday midday NFL odds sync (12:30pm ET)',
      ...syncOddsScheduleProps,
    });
    new CfnSchedule(this, 'SyncOddsSundayAfternoonSchedule', {
      name: 'sync-odds-sunday-afternoon',
      scheduleExpression: 'cron(30 15 ? * SUN *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Sunday afternoon NFL odds sync (3:30pm ET)',
      ...syncOddsScheduleProps,
    });
    new CfnSchedule(this, 'SyncOddsSundayEveningSchedule', {
      name: 'sync-odds-sunday-evening',
      scheduleExpression: 'cron(30 19 ? * SUN *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Sunday evening NFL odds sync (7:30pm ET)',
      ...syncOddsScheduleProps,
    });
    new CfnSchedule(this, 'SyncOddsMondaySchedule', {
      name: 'sync-odds-monday',
      scheduleExpression: 'cron(0 17 ? * MON *)',
      scheduleExpressionTimezone: syncTimezone,
      description: 'Monday NFL odds sync (5pm ET)',
      ...syncOddsScheduleProps,
    });

    // Score windows run after each major game slate.
    const gradeGamesScheduleProps = {
      groupName: 'locks',
      flexibleTimeWindow: { mode: 'OFF' },
      state: 'ENABLED',
      target: {
        arn: gradeGamesFunction.functionArn,
        roleArn: schedulerInvokeRole.roleArn,
        retryPolicy: {
          maximumRetryAttempts: 2,
        },
      },
    } as const;

    new CfnSchedule(this, 'GradeGamesFridaySchedule', {
      name: 'grade-games-friday',
      scheduleExpression: 'cron(0 1 ? * FRI *)',
      scheduleExpressionTimezone: 'America/New_York',
      description: 'Grade Thursday games (Fri 1am America/New_York)',
      ...gradeGamesScheduleProps,
    });
    new CfnSchedule(this, 'GradeGamesSaturdaySchedule', {
      name: 'grade-games-saturday',
      scheduleExpression: 'cron(0 1 ? * SAT *)',
      scheduleExpressionTimezone: 'America/New_York',
      description: 'Grade Friday or holiday games (Sat 1am America/New_York)',
      ...gradeGamesScheduleProps,
    });
    new CfnSchedule(this, 'GradeGamesSundayEarlySchedule', {
      name: 'grade-games-sunday-early',
      scheduleExpression: 'cron(0 17 ? * SUN *)',
      scheduleExpressionTimezone: 'America/New_York',
      description: 'Grade early Sunday games (Sun 5pm America/New_York)',
      ...gradeGamesScheduleProps,
    });
    new CfnSchedule(this, 'GradeGamesSundayLateSchedule', {
      name: 'grade-games-sunday-late',
      scheduleExpression: 'cron(30 21 ? * SUN *)',
      scheduleExpressionTimezone: 'America/New_York',
      description: 'Grade late Sunday games (Sun 9:30pm America/New_York)',
      ...gradeGamesScheduleProps,
    });
    new CfnSchedule(this, 'GradeGamesMondaySchedule', {
      name: 'grade-games-monday',
      scheduleExpression: 'cron(0 1 ? * MON *)',
      scheduleExpressionTimezone: 'America/New_York',
      description: 'Grade Sunday night game (Mon 1am America/New_York)',
      ...gradeGamesScheduleProps,
    });
    new CfnSchedule(this, 'GradeGamesTuesdaySchedule', {
      name: 'grade-games-tuesday',
      scheduleExpression: 'cron(0 1 ? * TUE *)',
      scheduleExpressionTimezone: 'America/New_York',
      description: 'Grade Monday night game (Tue 1am America/New_York)',
      ...gradeGamesScheduleProps,
    });

    new CfnSchedule(this, 'RemindIncompleteSundaySchedule', {
      name: 'remind-incomplete-sunday',
      groupName: 'locks',
      flexibleTimeWindow: { mode: 'OFF' },
      state: 'ENABLED',
      scheduleExpression: 'cron(0 12 ? * SUN *)',
      scheduleExpressionTimezone: 'America/New_York',
      description:
        'Nudge incomplete picks via web push (Sun 12pm America/New_York)',
      target: {
        arn: remindIncompleteFunction.functionArn,
        roleArn: schedulerInvokeRole.roleArn,
        retryPolicy: {
          maximumRetryAttempts: 2,
        },
      },
    });

    }

    if (preview) {
      const providers = this.node.findAll().filter(
        (node): node is CfnResource =>
          CfnResource.isCfnResource(node) &&
          node.cfnResourceType === 'AWS::Lambda::Function' &&
          node.node.path.includes('CustomResourceProvider'),
      );
      providers.forEach((fn, index) => {
        const id = providers.length === 1 ? 'S3AutoDelete' : `CustomProvider${index}`;
        const group = new LogGroup(this, `${id}LogGroup`, {
          logGroupName: `/aws/lambda/LocksPreviewStack-${id}`,
          retention: RetentionDays.TWO_WEEKS,
          removalPolicy: RemovalPolicy.DESTROY,
        });
        fn.addPropertyOverride('LoggingConfig', {
          LogGroup: group.logGroupName,
        });
      });
    }

    output(this, 'ApiEndpoint', httpApi.apiEndpoint, preview);
    output(this, 'Authority', userPool.userPoolProviderUrl, preview);
    output(this, 'CognitoDomain', userPoolDomain.baseUrl(), preview);
    output(this, 'CustomDomainName', preview ? '' : CUSTOM_DOMAIN_NAME, preview);
    output(this, 'DistributionDomainName', distribution.distributionDomainName, preview);
    output(this, 'DistributionId', distribution.distributionId, preview);
    output(this, 'GradeGamesFunctionName', gradeGamesFunction.functionName, preview);
    output(this, 'RemindIncompleteFunctionName', remindIncompleteFunction.functionName, preview);
    output(this, 'IncompletePicksFunctionName', incompletePicksFunction.functionName, preview);
    output(this, 'SyncOddsFunctionName', syncOddsFunction.functionName, preview);
    output(this, 'SiteBucketName', siteBucket.bucketName, preview);
    output(this, 'TableName', table.tableName, preview);
    output(this, 'UserPoolClientId', userPoolClient.userPoolClientId, preview);
    output(this, 'UserPoolId', userPool.userPoolId, preview);
  }
}

function output(stack: Stack, id: string, value: string, preview = false): void {
  new CfnOutput(stack, id, {
    ...(preview ? {} : { exportName: `Locks${id}` }),
    value,
  });
}
