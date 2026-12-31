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
  ['Ref', 'Sub', 'GetAtt', 'If', 'Not', 'Equals', 'And', 'Join'].map(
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
const ofType = (type: string) => Object.values(template.Resources).filter((resource) => resource.Type === type);
const properties = <T>(name: string) => template.Resources[name]!.Properties as T;

describe('template.yaml', () => {
  it('requires a token on every route of the app’s API except health and MCP, which checks keys itself', () => {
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
      expect(Properties.Auth?.Authorizer, Properties.Path).toBe(['/health', '/mcp'].includes(Properties.Path) ? 'NONE' : undefined);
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

  it('asks for nothing the deploy role may not do', () => {
    // Access logging needs logs:ListLogDeliveries. CloudFront policies for origin requests have to be AWS's own.
    expect(source).not.toContain('AccessLogSettings');
    expect(ofType('AWS::CloudFront::OriginRequestPolicy')).toEqual([]);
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
    for (const name of ['AppClientId', 'HostedZoneId', 'DomainName', 'SpotifyClientId']) expect(template.Parameters[name]?.Default, name).toBe('');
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
    const [api, ...otherBehaviors] = config.CacheBehaviors;
    const rewrite = (behavior: Behavior, uri: string): string => {
      const [association, ...others] = behavior.FunctionAssociations;
      expect(others).toEqual([]);
      expect(association!.EventType).toBe('viewer-request');
      const { FunctionCode } = properties<{ FunctionCode: string }>(association!.FunctionARN.GetAtt.split('.')[0]!);
      return (runInNewContext(`${FunctionCode}; handler({ request: { uri: ${JSON.stringify(uri)} } })`) as { uri: string }).uri;
    };

    it('keeps cookies away from the API, which refuses requests with over 10 KB of headers', () => {
      const { FunctionCode } = properties<{ FunctionCode: string }>('ApiPrefixFunction');
      const authorization = { value: 'Bearer synthetic' };
      const request = {
        uri: '/api/profile',
        headers: { authorization },
        cookies: { spark_auth: { value: 'synthetic' }, rsc_auth: { value: 'synthetic' } },
      };
      const forwarded: unknown = runInNewContext(`${FunctionCode}; handler({ request })`, { request });
      expect(forwarded).toMatchObject({ uri: '/profile', headers: { authorization } });
      expect(forwarded).toHaveProperty('cookies', {});
    });

    it('signs its bucket requests and serves only HTTPS', () => {
      expect(config.Origins.map(({ Id }) => Id)).toEqual(['app', 'api']);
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
      expect(rewrite(api!, '/api/mcp')).toBe('/mcp');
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
      const { If: choice } = headers.ContentSecurityPolicy!.ContentSecurityPolicy as { If: [string, { Sub: string }, { Sub: string }] };
      const [condition, { Sub: withSpotify }, { Sub: policy }] = choice;
      expect(policy).toBe(
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
          "connect-src 'self' https://cognito-idp.${AWS::Region}.amazonaws.com; " +
          "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      );
      // The prototype adds three hosts and nothing else.
      expect(withSpotify).toBe(
        policy
          .replace('blob:;', 'blob: https://i.scdn.co;')
          .replace('.amazonaws.com;', '.amazonaws.com https://accounts.spotify.com https://api.spotify.com;'),
      );
      expect(withSpotify).not.toMatch(/unsafe|\*/);
      expect(condition).toBe('AllowsSpotify');
      expect(template.Conditions.AllowsSpotify).toEqual({
        Not: [{ Equals: [{ Ref: 'SpotifyClientId' }, ''] }],
      });
      // Nothing else in the stack depends on it.
      expect(source.match(/AllowsSpotify/g)).toHaveLength(2);
      expect(source.match(/!Ref SpotifyClientId/g)).toHaveLength(1);
    });
  });

  describe('MCP', () => {
    it('is on every stack, without OAuth', () => {
      expect(Object.keys(template.Resources).filter((name) => name.startsWith('Mcp'))).toEqual(['McpFunction', 'McpFunctionRole', 'McpFunctionLogGroup']);
      for (const name of ['McpFunction', 'McpFunctionRole', 'McpFunctionLogGroup']) expect(template.Resources[name], name).not.toHaveProperty('Condition');
      expect(Object.keys(template.Conditions)).toEqual(['CreateAppClient', 'HasCustomDomain', 'AllowsSpotify']);
      expect(source).not.toMatch(/oauth|callback|ResourceServer/i);
      expect(ofType('AWS::Cognito::UserPoolClient')).toHaveLength(1);
    });

    it('shares the app’s API, with full-match routes and the settings its handler reads', () => {
      const mcp = properties<{ Events: Record<string, { Properties: Json }> }>('McpFunction');
      expect(mcp).toMatchObject({
        CodeUri: 'mcp/dist/mcp/',
        Handler: 'index.handler',
        Runtime: 'nodejs22.x',
        Architectures: ['arm64'],
        Role: { GetAtt: 'McpFunctionRole.Arn' },
        Environment: { Variables: { TABLE_NAME: { Ref: 'Table' } } },
      });
      expect(Object.values(mcp.Events).map(({ Properties }) => Properties)).toEqual(
        ['POST', 'GET', 'DELETE'].map((Method) => ({ ApiId: { Ref: 'Api' }, Method, Path: '/mcp', Auth: { Authorizer: 'NONE' } })),
      );
      expect(template.Outputs.McpUrl!.Value).toEqual({
        If: ['HasCustomDomain', { Sub: 'https://${DomainName}/api/mcp' }, { Sub: 'https://${Distribution.DomainName}/api/mcp' }],
      });
    });

    it('has the same table access as the API and no more', () => {
      const actions = (role: string) =>
        properties<{ Policies: { PolicyDocument: { Statement: { Action: unknown }[] } }[] }>(role).Policies[0]!.PolicyDocument.Statement.map(({ Action }) => Action);
      expect(actions('McpFunctionRole')).toEqual(actions('HttpFunctionRole'));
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
      'McpUrl',
      'TableName',
      'UserPoolId',
    ]);
    expect(template.Outputs.AppClientId!.Value).toEqual(CLIENT_ID);
  });
});
