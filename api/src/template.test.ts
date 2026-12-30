import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

interface JsYaml {
  load(source: string, options: { schema: unknown }): unknown;
  DEFAULT_SCHEMA: { extend(types: unknown[]): unknown };
  Type: new (tag: string, options: { kind: string; construct(data: unknown): unknown }) => unknown;
}
// Already installed through ESLint, and it ships no types.
const yaml = createRequire(import.meta.url)('js-yaml') as JsYaml;

const intrinsics = ['Ref', 'Sub', 'GetAtt'].map(
  (name) => new yaml.Type(`!${name}`, { kind: 'scalar', construct: (value) => ({ [name]: value }) }),
);
type Json = Record<string, unknown>;
interface Resource {
  Type: string;
  DeletionPolicy?: string;
  UpdateReplacePolicy?: string;
  Properties: Json;
}
const source = readFileSync(new URL('../../template.yaml', import.meta.url), 'utf8');
const template = yaml.load(source, { schema: yaml.DEFAULT_SCHEMA.extend(intrinsics) }) as {
  Parameters: Record<string, { Default?: unknown }>;
  Resources: Record<string, Resource>;
};
const ofType = (type: string) => Object.values(template.Resources).filter((resource) => resource.Type === type);
const properties = <T>(name: string) => template.Resources[name]!.Properties as T;

describe('template.yaml', () => {
  it('requires a token on every route except health', () => {
    const api = properties<{ Auth: { DefaultAuthorizer: string; Authorizers: Record<string, Json> } }>('Api');
    expect(api.Auth.Authorizers[api.Auth.DefaultAuthorizer]).toMatchObject({
      JwtConfiguration: {
        issuer: { Sub: 'https://cognito-idp.${AWS::Region}.amazonaws.com/${UserPoolId}' },
        audience: [{ Ref: 'AppClientId' }],
      },
    });
    const events = ofType('AWS::Serverless::Function').flatMap(({ Properties }) =>
      Object.values(Properties.Events as Record<string, { Properties: { Path: string; Auth?: { Authorizer: string } } }>),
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
    expect(statements).toHaveLength(3);
    expect(JSON.stringify(statements)).not.toContain('*');
    expect(statements.flatMap(({ Action }) => Action)).not.toContain('dynamodb:Scan');
    for (const { Properties } of ofType('AWS::Serverless::Function')) expect(Properties.Role).toBeDefined();
  });

  it('protects the table from deletion and loss', () => {
    const [table, ...others] = ofType('AWS::DynamoDB::Table');
    expect(others).toEqual([]);
    expect(table).toMatchObject({
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        DeletionProtectionEnabled: true,
        PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
        SSESpecification: { SSEEnabled: true },
        TimeToLiveSpecification: { AttributeName: 'expiresAt', Enabled: true },
        GlobalSecondaryIndexes: [{ IndexName: 'gsi1' }],
      },
    });
  });

  it('expires logs and allows only the configured origin', () => {
    const groups = ofType('AWS::Logs::LogGroup');
    expect(groups.length).toBeGreaterThan(0);
    for (const { Properties } of groups) expect(Properties.RetentionInDays).toBeDefined();
    expect(properties<{ CorsConfiguration: Json }>('Api').CorsConfiguration.AllowOrigins).toEqual([{ Ref: 'AppOrigin' }]);
  });

  it('commits no environment-specific values', () => {
    for (const name of ['UserPoolId', 'AppClientId', 'AppOrigin']) {
      expect(template.Parameters[name], name).toBeDefined();
      expect(template.Parameters[name]).not.toHaveProperty('Default');
    }
    expect(source).not.toMatch(/\b\d{12}\b|_[A-Za-z0-9]{9}\b/);
  });

  it('runs the bundle the build writes, with every setting the handler reads', () => {
    expect(properties('HttpFunction')).toMatchObject({
      CodeUri: 'api/dist/http/',
      Handler: 'index.handler',
      Runtime: 'nodejs22.x',
      Architectures: ['arm64'],
      Environment: { Variables: { TABLE_NAME: { Ref: 'Table' }, USER_POOL_ID: {}, APP_CLIENT_IDS: {}, ALLOWED_ORIGINS: {} } },
    });
  });
});
