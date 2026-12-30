import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

interface JsYaml {
  load(source: string, options: { schema: unknown }): unknown;
  DEFAULT_SCHEMA: { extend(types: unknown[]): unknown };
  Type: new (tag: string, options: { kind: string; construct(data: unknown): unknown }) => unknown;
}
// Already installed through ESLint, and it ships no types.
const yaml = createRequire(import.meta.url)('js-yaml') as JsYaml;

const intrinsics = (['scalar', 'sequence'] as const).flatMap((kind) =>
  ['Ref', 'Sub', 'GetAtt', 'If', 'Not', 'Equals', 'Join'].map(
    (name) => new yaml.Type(`!${name}`, { kind, construct: (value) => ({ [name]: value }) }),
  ),
);
type Json = Record<string, unknown>;
interface Resource {
  Type: string;
  Condition?: string;
  DeletionPolicy?: string;
  UpdateReplacePolicy?: string;
  Properties: Json;
}
const source = readFileSync(new URL('../../template.yaml', import.meta.url), 'utf8');
const template = yaml.load(source, { schema: yaml.DEFAULT_SCHEMA.extend(intrinsics) }) as {
  Parameters: Record<string, { Type: string; Default?: unknown }>;
  Conditions: Record<string, unknown>;
  Resources: Record<string, Resource>;
  Outputs: Record<string, { Value: unknown }>;
};
const CLIENT_ID = { If: ['CreateAppClient', { Ref: 'AppClient' }, { Ref: 'AppClientId' }] };
interface Behavior extends Json {
  FunctionAssociations: { EventType: string; FunctionARN: { GetAtt: string } }[];
}
interface DistributionConfig extends Json {
  DefaultCacheBehavior: Behavior;
  CacheBehaviors: Behavior[];
  Origins: Json[];
}
const NO_VALUE = { Ref: 'AWS::NoValue' };
/** The parts of a list that exist with or without MCP. */
const resolveMcp = <T>(items: T[], enabled: boolean): T[] =>
  items.flatMap((item) => {
    const { If: choice } = item as { If?: [string, T, T] };
    if (!choice) return [item];
    expect(choice[0]).toBe('HasMcp');
    expect(choice[2]).toEqual(NO_VALUE);
    return enabled ? [choice[1]] : [];
  });
const ofType = (type: string) => Object.values(template.Resources).filter((resource) => resource.Type === type);
const properties = <T>(name: string) => template.Resources[name]!.Properties as T;

describe('template.yaml', () => {
  it('requires a token on every route of the app’s API except health', () => {
    const api = properties<{ Auth: { DefaultAuthorizer: string; Authorizers: Record<string, Json> } }>('Api');
    expect(api.Auth.Authorizers[api.Auth.DefaultAuthorizer]).toMatchObject({
      JwtConfiguration: {
        issuer: { Sub: 'https://cognito-idp.${AWS::Region}.amazonaws.com/${UserPoolId}' },
        audience: [CLIENT_ID],
      },
    });
    const events = ofType('AWS::Serverless::Function').flatMap(({ Properties }) =>
      Object.values((Properties.Events ?? {}) as Record<string, { Properties: { Path: string; Auth?: { Authorizer: string } } }>),
    );
    expect(events.length).toBeGreaterThan(1);
    for (const { Properties } of events) {
      expect(Properties.Auth?.Authorizer, Properties.Path).toBe(Properties.Path === '/health' ? 'NONE' : undefined);
    }
  });

  it('grants no wildcard and keeps to one table', () => {
    expect(source).not.toMatch(/ManagedPolicy|AmazonDynamoDB|Policies: *Dynamo/);
    const statements = ofType('AWS::IAM::Role').flatMap(({ Properties }) =>
      (Properties.Policies as { PolicyDocument: { Statement: { Action: string | string[]; Resource: unknown }[] } }[]).flatMap(
        ({ PolicyDocument }) => PolicyDocument.Statement,
      ),
    );
    expect(statements).toHaveLength(6);
    expect(JSON.stringify(statements)).not.toContain('*');
    expect(statements.flatMap(({ Action }) => Action)).not.toContain('dynamodb:Scan');
    for (const { Properties } of ofType('AWS::Serverless::Function')) expect(Properties.Role).toBeDefined();
  });

  it('has no alarms or notifications, as the owner decided', () => {
    const types = Object.values(template.Resources).map(({ Type }) => Type);
    expect(types.filter((type) => /^AWS::(CloudWatch::.*Alarm|SNS::)/.test(type))).toEqual([]);
  });

  it('protects the table from deletion and loss', () => {
    const [table, ...others] = ofType('AWS::DynamoDB::Table');
    expect(others).toEqual([]);
    expect(table).toMatchObject({
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        DeletionProtectionEnabled: true,
        SSESpecification: { SSEEnabled: true },
        TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
        GlobalSecondaryIndexes: [{ IndexName: 'gsi1' }],
      },
    });
    // The owner chose to go without it. The deploy role has no permission for it either.
    expect(table!.Properties).not.toHaveProperty('PointInTimeRecoverySpecification');
  });

  it('expires logs and gives no other origin access', () => {
    const groups = ofType('AWS::Logs::LogGroup');
    expect(groups.length).toBeGreaterThan(0);
    for (const { Properties } of groups) expect(Properties.RetentionInDays).toBeDefined();
    expect(properties('Api')).not.toHaveProperty('CorsConfiguration');
    expect(properties('HttpFunction')).toMatchObject({ Environment: { Variables: { ALLOWED_ORIGINS: 'same-origin' } } });
  });

  it('reads the shared pool ID from rsc-core’s SSM parameter', () => {
    expect(template.Parameters.UserPoolId).toMatchObject({
      Type: 'AWS::SSM::Parameter::Value<String>',
      Default: '/readysetcloud/auth/user-pool-id',
    });
    expect(template.Parameters.UserPoolId).not.toHaveProperty('AllowedPattern');
  });

  it('commits no environment-specific values', () => {
    for (const name of ['AppClientId', 'HostedZoneId', 'DomainName', 'McpCallbackUrls']) expect(template.Parameters[name]?.Default, name).toBe('');
    expect(template.Parameters.Stage).not.toHaveProperty('Default');
    expect(source).not.toMatch(/\b\d{12}\b|_[A-Za-z0-9]{9}\b/);
  });

  it('runs the bundle the build writes, with every setting the handler reads', () => {
    expect(properties('HttpFunction')).toMatchObject({
      CodeUri: 'api/dist/http/',
      Handler: 'index.handler',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Environment: { Variables: { TABLE_NAME: { Ref: 'Table' }, USER_POOL_ID: {}, APP_CLIENT_IDS: CLIENT_ID, ALLOWED_ORIGINS: 'same-origin' } },
    });
  });

  it('creates a public app client with only the flows the app uses', () => {
    expect(template.Conditions.CreateAppClient).toEqual({ Equals: [{ Ref: 'AppClientId' }, ''] });
    expect(template.Resources.AppClient).toMatchObject({
      Type: 'AWS::Cognito::UserPoolClient',
      Condition: 'CreateAppClient',
      Properties: {
        UserPoolId: { Ref: 'UserPoolId' },
        GenerateSecret: false,
        ExplicitAuthFlows: ['ALLOW_USER_PASSWORD_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
        PreventUserExistenceErrors: 'ENABLED',
        EnableTokenRevocation: true,
        IdTokenValidity: 60,
        TokenValidityUnits: { IdToken: 'minutes' },
      },
    });
  });

  it('keeps the bucket private to its own distribution', () => {
    expect(properties('AppBucket')).toMatchObject({
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: {},
    });
    const { Statement } = properties<{ PolicyDocument: { Statement: Json[] } }>('AppBucketPolicy').PolicyDocument;
    expect(Statement).toEqual([
      {
        Effect: 'Allow',
        Principal: { Service: 'cloudfront.amazonaws.com' },
        Action: 's3:GetObject',
        Resource: { Sub: '${AppBucket.Arn}/*' },
        Condition: {
          StringEquals: {
            'AWS:SourceArn': { Sub: 'arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:distribution/${Distribution}' },
          },
        },
      },
    ]);
  });

  describe('distribution', () => {
    const config = properties<{ DistributionConfig: DistributionConfig }>('Distribution').DistributionConfig;
    const app = config.DefaultCacheBehavior;
    const [api, ...otherBehaviors] = resolveMcp(config.CacheBehaviors, false);
    const rewrite = (behavior: Behavior, uri: string): string => {
      const [association, ...others] = behavior.FunctionAssociations;
      expect(others).toEqual([]);
      expect(association!.EventType).toBe('viewer-request');
      const { FunctionCode } = properties<{ FunctionCode: string }>(association!.FunctionARN.GetAtt.split('.')[0]!);
      return (runInNewContext(`${FunctionCode}; handler({ request: { uri: ${JSON.stringify(uri)} } })`) as { uri: string }).uri;
    };

    it('signs its bucket requests and serves only HTTPS', () => {
      expect(resolveMcp(config.Origins, false).map(({ Id }) => Id)).toEqual(['app', 'api']);
      expect(config.Origins[0]).toMatchObject({ Id: 'app', OriginAccessControlId: { Ref: 'AppAccessControl' } });
      expect(properties('AppAccessControl')).toMatchObject({
        OriginAccessControlConfig: { SigningBehavior: 'always', SigningProtocol: 'sigv4' },
      });
      expect(app).toMatchObject({ TargetOriginId: 'app', ViewerProtocolPolicy: 'redirect-to-https', Compress: true });
      expect(config.ViewerCertificate).toMatchObject({
        If: ['HasCustomDomain', { MinimumProtocolVersion: 'TLSv1.2_2021' }, { CloudFrontDefaultCertificate: true }],
      });
    });

    it.each([
      ['/', '/index.html'],
      ['/calendar', '/index.html'],
      ['/exercises/bench.flat.barbell', '/index.html'],
      ['/assets/index-abc123.js', '/assets/index-abc123.js'],
      ['/sprites/idle.png', '/sprites/idle.png'],
      ['/sw.js', '/sw.js'],
      ['/manifest.webmanifest', '/manifest.webmanifest'],
      ['/icons/icon-192.png', '/icons/icon-192.png'],
    ])('serves %s from %s', (uri, expected) => expect(rewrite(app, uri)).toBe(expected));

    it('passes the API through uncached, without its prefix and without masking errors', () => {
      expect(otherBehaviors).toEqual([]);
      expect(api).toMatchObject({
        PathPattern: '/api/*',
        TargetOriginId: 'api',
        ViewerProtocolPolicy: 'https-only',
        CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
        OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
      });
      expect(rewrite(api!, '/api/health')).toBe('/health');
      expect(rewrite(api!, '/api/sessions/api/sets')).toBe('/sessions/api/sets');
      expect(config).not.toHaveProperty('CustomErrorResponses');
    });

    it('sends security headers on every response', () => {
      for (const behavior of [app, api]) expect(behavior!.ResponseHeadersPolicyId).toEqual({ Ref: 'SecurityHeaders' });
      const { SecurityHeadersConfig: headers } = properties<{
        ResponseHeadersPolicyConfig: { SecurityHeadersConfig: Record<string, Json> };
      }>('SecurityHeaders').ResponseHeadersPolicyConfig;
      expect(Object.keys(headers).sort()).toEqual([
        'ContentSecurityPolicy',
        'ContentTypeOptions',
        'FrameOptions',
        'ReferrerPolicy',
        'StrictTransportSecurity',
      ]);
      const { Sub: policy } = headers.ContentSecurityPolicy!.ContentSecurityPolicy as { Sub: string };
      expect(policy).toContain("connect-src 'self' https://cognito-idp.${AWS::Region}.amazonaws.com;");
      expect(policy).not.toMatch(/unsafe|\*/);
    });
  });

  describe('MCP', () => {
    const URL = { Ref: 'McpResourceServer' };

    it('exists only with a callback URL', () => {
      expect(template.Parameters.McpCallbackUrls).toMatchObject({ Type: 'CommaDelimitedList', Default: '' });
      expect(template.Conditions.HasMcp).toEqual({ Not: [{ Equals: [{ Join: ['', { Ref: 'McpCallbackUrls' }] }, ''] }] });
      const parts = Object.entries(template.Resources).filter(([name]) => name.startsWith('Mcp'));
      expect(parts).toHaveLength(10);
      for (const [name, { Condition }] of parts) expect(Condition, name).toBe('HasMcp');
      for (const name of ['McpUrl', 'McpClientId']) expect(template.Outputs[name], name).toHaveProperty('Condition', 'HasMcp');
    });

    it('defines its scopes under its own public URL, which Cognito and the function both use', () => {
      expect(properties('McpResourceServer')).toMatchObject({
        Identifier: { If: ['HasCustomDomain', { Sub: 'https://${DomainName}/mcp' }, { Sub: 'https://${Distribution.DomainName}/mcp' }] },
        Scopes: [{ ScopeName: 'read' }, { ScopeName: 'plan' }, { ScopeName: 'sensitive' }],
      });
      expect(properties('McpFunction')).toMatchObject({
        CodeUri: 'mcp/dist/mcp/',
        Handler: 'index.handler',
        Runtime: 'nodejs22.x',
        Architectures: ['arm64'],
        Role: { GetAtt: 'McpFunctionRole.Arn' },
        Environment: { Variables: { TABLE_NAME: { Ref: 'Table' }, USER_POOL_ID: {}, MCP_CLIENT_IDS: { Ref: 'McpClient' }, MCP_RESOURCE_URL: URL } },
      });
      expect(template.Outputs.McpUrl!.Value).toEqual(URL);
    });

    it('signs coaches in through a public client with a code grant and nothing else', () => {
      expect(properties('McpClient')).toMatchObject({
        GenerateSecret: false,
        AllowedOAuthFlowsUserPoolClient: true,
        AllowedOAuthFlows: ['code'],
        AllowedOAuthScopes: ['read', 'plan', 'sensitive'].map((scope) => ({ Sub: `\${McpResourceServer}/${scope}` })),
        CallbackURLs: { Ref: 'McpCallbackUrls' },
        ExplicitAuthFlows: ['ALLOW_REFRESH_TOKEN_AUTH'],
        EnableTokenRevocation: true,
      });
      // The app's API must never accept this client's tokens.
      expect(JSON.stringify([properties('Api'), properties('HttpFunction')])).not.toContain('Mcp');
    });

    it('has the same table access as the API and no more', () => {
      const actions = (role: string) =>
        properties<{ Policies: { PolicyDocument: { Statement: { Action: unknown }[] } }[] }>(role).Policies[0]!.PolicyDocument.Statement.map(({ Action }) => Action);
      expect(actions('McpFunctionRole')).toEqual(actions('HttpFunctionRole'));
    });

    it('is served uncached on the app’s domain, with its OAuth metadata, from an open route', () => {
      const { DistributionConfig: config } = properties<{ DistributionConfig: DistributionConfig }>('Distribution');
      expect(resolveMcp(config.Origins, true).at(-1)).toMatchObject({ Id: 'mcp', DomainName: { Sub: '${McpApi}.execute-api.${AWS::Region}.${AWS::URLSuffix}' } });
      const [, ...behaviors] = resolveMcp(config.CacheBehaviors, true);
      expect(behaviors.map(({ PathPattern }) => PathPattern)).toEqual(['/mcp', '/.well-known/oauth-protected-resource*']);
      for (const behavior of behaviors) {
        expect(behavior).toMatchObject({
          TargetOriginId: 'mcp',
          ViewerProtocolPolicy: 'https-only',
          CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
          OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
          ResponseHeadersPolicyId: { Ref: 'SecurityHeaders' },
        });
        expect(behavior).not.toHaveProperty('FunctionAssociations');
      }
      // The function checks tokens itself. No other API may have an open catch-all.
      expect(ofType('AWS::ApiGatewayV2::Route').map(({ Properties }) => Properties)).toEqual([
        { ApiId: { Ref: 'McpApi' }, RouteKey: '$default', AuthorizationType: 'NONE', Target: { Sub: 'integrations/${McpIntegration}' } },
      ]);
      expect(properties('McpInvokePermission')).toMatchObject({
        SourceArn: { Sub: 'arn:${AWS::Partition}:execute-api:${AWS::Region}:${AWS::AccountId}:${McpApi}/*' },
      });
    });
  });

  it('creates domain resources only when there is a hosted zone', () => {
    expect(template.Conditions.HasCustomDomain).toEqual({ Not: [{ Equals: [{ Ref: 'HostedZoneId' }, ''] }] });
    const domain = [...ofType('AWS::CertificateManager::Certificate'), ...ofType('AWS::Route53::RecordSet')];
    expect(domain).toHaveLength(3);
    for (const { Condition } of domain) expect(Condition).toBe('HasCustomDomain');
    expect(properties<{ DistributionConfig: Json }>('Distribution').DistributionConfig.Aliases).toMatchObject({
      If: ['HasCustomDomain', [{ Ref: 'DomainName' }], {}],
    });
  });

  it('outputs what the deploy scripts read', () => {
    expect(Object.keys(template.Outputs).sort()).toEqual([
      'ApiUrl',
      'AppBucketName',
      'AppClientId',
      'AppUrl',
      'DistributionId',
      'FunctionName',
      'McpClientId',
      'McpUrl',
      'TableName',
      'UserPoolId',
    ]);
    expect(template.Outputs.AppClientId!.Value).toEqual(CLIENT_ID);
  });
});
