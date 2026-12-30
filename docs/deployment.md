# Deployment

**Written but not executed.** Nothing here has been deployed, and no command below has run against AWS. The template is checked only by unit tests. Run `sam validate --lint` before the first deploy.

`template.yaml` creates an HTTP API, one Lambda function and one DynamoDB table. It does not create the Cognito user pool, the app's S3 and CloudFront hosting, or the MCP adapter.

## Prerequisites

AWS SAM CLI, credentials for the target account, and Node 22. In the shared Cognito user pool, create an app client for Spark alone:

| Setting | Value | Why |
|---|---|---|
| Client secret | None | Browser client |
| Authentication flows | `ALLOW_USER_PASSWORD_AUTH`, `ALLOW_REFRESH_TOKEN_AUTH` | `@readysetcloud/ui/auth` uses exactly these |
| Token revocation | Enabled | Sign-out revokes the refresh token |
| Prevent user existence errors | Enabled | |
| ID token expiry | 60 minutes or less | An issued ID token works until it expires |

| Parameter | Source |
|---|---|
| `UserPoolId` | Cognito console. The stack must be in the pool's region |
| `AppClientId` | The client above |
| `AppOrigin` | Where the app is served, such as `https://spark.example` |
| `LogRetentionDays` | Optional, 30 by default |

Keep real values out of this repository, including `samconfig.toml`.

## Local development

No AWS needed. Copy `app/.env.example` to `app/.env.local`, then:

~~~sh
npm run dev -w @spark/api -- --seed
npm run dev -w @spark/app
~~~

Both athletes on the sign-in screen are fictional. See [api/README.md](../api/README.md).

## Deploy

~~~sh
npm ci && npm run check
npm run build -w @spark/api
sam validate --lint
sam deploy --parameter-overrides UserPoolId=… AppClientId=… AppOrigin=https://…
~~~

Skip `sam build`; the npm script already bundles the function. Review the change set, and stop if it replaces or removes `Table`. Then build the app with `VITE_API_URL` set to the `ApiUrl` output, plus `VITE_AUTH_REGION` and `VITE_AUTH_CLIENT_ID`. Leave `VITE_AUTH_MODE` unset; production builds ignore it.

Check that `GET /health` answers 200 and `GET /me` without a token answers 401.

## Verify against the real pool

Tests use locally signed tokens and mocked Cognito responses. A person must confirm these with a test account before release:

1. Password sign-in succeeds with Spark's client, and `GET /me` returns that account's `sub`.
2. The ID token has `token_use: id`, `aud` equal to Spark's client, and the issuer `https://cognito-idp.<region>.amazonaws.com/<pool>`. The API Gateway authorizer accepts only that issuer. The function also accepts Cognito's newer `issuer-cognito-idp` form.
3. A token from another application in the pool gets 401.
4. The session refreshes after the ID token expires, and signing out stops further refreshes.
5. A temporary password leads to the new-password form.
6. On a `readysetcloud.io` host, signing in to or out of Spark leaves other applications signed in. Spark uses its own `spark_auth` cookie. The shared cookie would carry another client's token, which Spark's API rejects and Spark's client cannot refresh.
7. A preflight request from `AppOrigin` succeeds, and one from another origin does not.
8. Two test accounts cannot see each other's `/export`.

The package has no hosted or delegated flow. #10 needs a separate Cognito client using authorization code with PKCE, and a resource server `spark` with scopes `read`, `plan` and `sensitive`.

The package keeps tokens in `localStorage`, where any script on the origin can read them. Serve the app with a strict content security policy and no third-party scripts.

## Roll back

**Failed deploy.** CloudFormation restores the previous stack by itself.

**Bad code.** Each deploy publishes a version behind the `live` alias. Point it at the last good version:

~~~sh
aws lambda list-versions-by-function --function-name <FunctionName>
aws lambda update-alias --function-name <FunctionName> --name live --function-version <version>
~~~

A version includes its environment variables. The alias now differs from the stack, so redeploy the good commit soon.

**Bad template.** Check out the last good commit, rebuild and deploy. Records already written stay, so older code must be able to read them. Never change what an existing sort key or schema version means.

**Bad data.** Point-in-time recovery covers up to 35 days and always restores to a new table:

~~~sh
aws dynamodb restore-table-to-point-in-time --source-table-name <TableName> \
  --target-table-name <TableName>-restored --restore-date-time <UTC time>
~~~

Compare, then copy the affected items back. To switch tables instead, first re-enable TTL, point-in-time recovery and deletion protection, which a restore does not carry over, then import the table into the stack. Changing only `TABLE_NAME` fails because the function's role covers just the stack's table.

**Removing the stack.** Deleting it keeps the table. A new stack creates an empty one, so import the old table if you need its data. To erase data for good, turn off deletion protection and delete the table by hand.

## Revoke and rotate

- **One athlete.** Disable the user or run `aws cognito-idp admin-user-global-sign-out`. This stops refreshes. An issued ID token still works until it expires, because verification is offline.
- **Everyone.** Create a new app client, deploy with its ID, and rebuild the app. Every earlier token fails at once. Then delete the old client.
- **Signing keys.** Cognito rotates them. The function fetches an unknown key on demand.
- The function has no secrets of its own to rotate.
