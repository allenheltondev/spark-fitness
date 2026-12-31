# Deployment

**Both stages are deployed.** Staging and production each created their stack, published the app and passed the smoke check; production is at `https://spark.readysetcloud.io`. Sign-in against the real user pool and the MCP endpoint have not been exercised on either ([first deploy](#first-deploy)).

| Event | Result |
|---|---|
| Open or update a pull request into `main` | Checks, then **staging** |
| Merge to `main` | Checks, then **production** |
| Run the Deploy workflow by hand | Checks, then either stage at any ref. For rollback and re-runs |

**Every merge to `main` deploys production.** For a gate, add required reviewers to the `Production` environment.

Staging is one shared stack that holds the newest pull request deploy, so two open pull requests replace each other. Its data stays between deploys. Deploys to a stage run one at a time, and GitHub keeps only the newest one waiting. Pull requests from forks and Dependabot get the checks but no deploy.

## What a stack holds

`template.yaml` creates one stack per stage, `spark-staging` and `spark-production`: a private bucket and CloudFront distribution for the app, an HTTP API, one Lambda function for the app and one for the [MCP server](#mcp-for-coaches), a DynamoDB table and Spark's Cognito app client. It does not create the user pool.

The distribution serves the app and passes `/api/*` to the API, so there is no CORS. `/api/mcp` is the MCP server. Unknown app routes return `index.html`. API errors arrive unchanged. The content security policy allows only the app's own origin and Cognito; anything new must be added to `SecurityHeaders`. On staging, `SPOTIFY_CLIENT_ID` adds three Spotify hosts.

Production is served at `spark.<zone>`. Staging has no hosted zone and uses its `cloudfront.net` address.

## Set up once

### Region

Deploy to `us-east-1`. The stack must share an account and region with rsc-core's user pool, because SSM parameters and Cognito issuers are regional. CloudFront also reads certificates only from `us-east-1`. In another region the custom domain fails, and `stack.sh` refuses to try.

rsc-core must already be deployed there. CloudFormation reads the pool ID from its SSM parameter, `/readysetcloud/auth/user-pool-id`, on each deploy.

### GitHub environments

`Staging` and `Production`, named exactly so.

| Name | Kind | Where | Purpose |
|---|---|---|---|
| `AWS_DEPLOYMENT_ROLE_ARN` | Secret | Both | Role to assume |
| `HOSTED_ZONE_ID` | Variable | Production, required | Route 53 public zone for the domain |
| `DOMAIN_NAME` | Variable | Optional | Replaces `spark.<zone>` |
| `AWS_REGION` | Variable | Optional | `us-east-1` by default |
| `APP_CLIENT_ID` | Variable | Optional | Uses an existing Spark client instead of creating one |
| `SPOTIFY_CLIENT_ID` | Variable | Staging, optional | Turns on [Spotify](spotify.md#turn-it-on), in the app and its security policy. Public. Production ignores it |
| `SPOTIFY_CLIENT_ID_PRODUCTION` | Variable | Production, optional | The same for production. Its own name, because a variable set for the whole repository reaches every environment |

Limit the `Production` environment to the `main` branch. The workflow also refuses production commits that are not on `main`.

Anyone who can push a branch can run code with the staging role, because pull requests deploy before review. Use a separate role for each stage and give the staging one no access to production resources.

### Role trust

The account needs GitHub's OIDC provider, `token.actions.githubusercontent.com`, with audience `sts.amazonaws.com`. An account can hold only one, so reuse it if another project made it.

**This repository uses GitHub's newer subject format.** GitHub adds owner and repository IDs to the subject for repositories [created after July 15, 2026](https://docs.github.com/en/actions/reference/security/oidc). A trust policy copied from an older repository fails with `Not authorized to perform sts:AssumeRoleWithWebIdentity`.

~~~json
{
  "Effect": "Allow",
  "Principal": { "Federated": "arn:aws:iam::<ACCOUNT>:oidc-provider/token.actions.githubusercontent.com" },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "repo:allenheltondev@<OWNER_ID>/spark-fitness@<REPO_ID>:environment:Staging"
    }
  }
}
~~~

The production role ends in `environment:Production`. Get both IDs with `gh api repos/allenheltondev/spark-fitness --jq '.owner.id, .id'`. GitHub's page gives no example that combines the new format with an environment. If the role is still refused, look up the actual subject in the CloudTrail `AssumeRoleWithWebIdentity` event.

### Role permissions

An outline for one stage, not yet tested. Replace `<STAGE>`, `<ACCOUNT>`, `<REGION>`, `<POOL_ID>` and `<ZONE_ID>`.

| Actions | Resource |
|---|---|
| `cloudformation:*`, which includes the `DeleteStack` that `stack.sh` needs after a failed first deploy | `stack/spark-<STAGE>/*`, `stack/aws-sam-cli-managed-default/*` |
| `cloudformation:CreateChangeSet` | `arn:aws:cloudformation:<REGION>:aws:transform/Serverless-2016-10-31` |
| `cloudformation:GetTemplateSummary`, `ValidateTemplate` | `*` |
| `s3:*` | `spark-<STAGE>-*` and `aws-sam-cli-managed-default-*`, buckets and objects |
| `lambda:*` | `function:spark-<STAGE>-*` |
| `apigateway:*` | `arn:aws:apigateway:<REGION>::/apis*`, `/tags/*` |
| `dynamodb:CreateTable`, `DescribeTable`, `UpdateTable`, `DeleteTable`, `DescribeTimeToLive`, `UpdateTimeToLive`, `TagResource`, `UntagResource`, `ListTagsOfResource` | `table/spark-<STAGE>-*` |
| `iam:CreateRole`, `DeleteRole`, `GetRole`, `UpdateRole`, `UpdateAssumeRolePolicy`, `TagRole`, `UntagRole`, `PutRolePolicy`, `GetRolePolicy`, `DeleteRolePolicy`, `ListRolePolicies`, `ListAttachedRolePolicies` | `role/spark-<STAGE>-*` |
| `iam:PassRole` | The same roles, with `iam:PassedToService` set to `lambda.amazonaws.com` |
| `iam:CreateServiceLinkedRole` | `role/aws-service-role/ops.apigateway.amazonaws.com/*` |
| `logs:*` | `log-group:spark-<STAGE>-*` |
| `cloudfront:*` | `*`. CloudFront names resources by generated ID |
| `cognito-idp:CreateUserPoolClient`, `DescribeUserPoolClient`, `UpdateUserPoolClient`, `DeleteUserPoolClient` | `userpool/<POOL_ID>` |
| `ssm:GetParameters`, `GetParameter` | `parameter/readysetcloud/auth/*` |

Production also needs:

| Actions | Resource |
|---|---|
| `acm:RequestCertificate`, `DescribeCertificate`, `DeleteCertificate`, `AddTagsToCertificate`, `ListTagsForCertificate` | `*` |
| `route53:GetHostedZone`, `ChangeResourceRecordSets`, `ListResourceRecordSets` | `hostedzone/<ZONE_ID>` |
| `route53:GetChange` | `change/*` |

The DynamoDB row covers every property that the template sets on the table: keys, index, encryption, deletion protection and TTL. CloudFormation's table handler may also read settings that the template leaves alone, such as Contributor Insights. If a deploy names another `Describe` or `Get` action, add it.

Two limits to know. The Cognito actions cover the whole shared pool, so this role could change another application's client. `cloudfront:*` covers every distribution in the account. If either is unacceptable, create Spark's client by hand and set `APP_CLIENT_ID`, or use separate accounts.

A client made by hand needs no secret, the flows `ALLOW_USER_PASSWORD_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`, token revocation, user existence errors prevented, and an ID token expiry of 60 minutes or less. Never reuse another application's client. Setting `APP_CLIENT_ID` later deletes the client the stack made and signs everyone out.

## Local development

No AWS needed. Copy `app/.env.example` to `app/.env.local`, then:

~~~sh
npm run dev -w @spark/api -- --seed
npm run dev -w @spark/app
~~~

Both athletes on the sign-in screen are fictional. See [api/README.md](../api/README.md).

## First deploy

1. Confirm the setup above. Also confirm that nothing in the zone already uses the production name, because CloudFormation will not take over an existing record.
2. Open a pull request. Watch staging deploy, then do the checks below against it.
3. Merge. Production waits for its certificate, usually a few minutes.

**What the first Staging attempt showed.** OIDC role assumption worked. Stack creation failed because the role lacked `dynamodb:UpdateContinuousBackups`, which point-in-time recovery needs. The owner chose to remove point-in-time recovery from the table rather than grant it. The role must still have every other action listed above.

A failed first deploy leaves the stack in `ROLLBACK_COMPLETE`. `stack.sh` deletes such a stack before the next try. Each failed attempt can leave an empty table behind, because tables are retained and protected. Check that it is empty, turn off deletion protection and delete it.

### Verify against the real pool

The workflow checks that the app and `/api/health` answer, that `/api/me` without a token answers 401, and that `/api/mcp` without a key gets the MCP server's own 401. Tests use locally signed tokens and mocked Cognito responses, so a person must confirm the rest with test accounts:

1. Password sign-in succeeds, and `GET /api/me` returns that account's `sub`.
2. The ID token has `token_use: id`, `aud` equal to Spark's client, and the issuer `https://cognito-idp.<region>.amazonaws.com/<pool>`. The API Gateway authorizer accepts only that issuer. The function also accepts Cognito's newer `issuer-cognito-idp` form.
3. A token from another application in the pool gets 401.
4. The session refreshes after the ID token expires, and signing out stops further refreshes.
5. A temporary password leads to the new-password form.
6. On a `readysetcloud.io` host, signing in to or out of Spark leaves other applications signed in. Spark uses its own `spark_auth` cookie. The shared cookie would carry another client's token, which Spark's API rejects and Spark's client cannot refresh.
7. `/calendar` loads directly, and the browser console shows no content security policy errors.
8. Two test accounts cannot see each other's `/export`.

Any account in the shared pool can sign in to Spark, including ones made for other applications.

## MCP for coaches

Every stack serves MCP at `https://<app>/api/mcp`, the stack output `McpUrl`. In production that is `https://spark.readysetcloud.io/api/mcp`. There is nothing to turn on, and nothing to set up in Cognito.

An AI assistant connects with a personal key. The athlete:

1. Opens **Settings → MCP keys** in Spark, names a key and chooses what it may do. Reading training is always included. Changing plans and seeing private details, such as body weight, are separate choices.
2. Copies the key. Spark shows it once and stores only a hash.
3. Gives the assistant the address and the key, as the header `Authorization: Bearer <key>`. Settings has a configuration to paste. For Claude Code:

~~~sh
export SPARK_MCP_KEY='sparkmcp_…'
claude mcp add --transport http spark https://spark.readysetcloud.io/api/mcp --header 'Authorization: Bearer ${SPARK_MCP_KEY}'
~~~

The single quotes keep the key itself out of the saved configuration. An assistant that offers only a sign-in page, with no place for a header, cannot connect.

A key acts for the athlete who made it and no one else. It lasts 90 days unless the athlete picks another life, up to 366 days. An athlete can hold five live keys. No key can create, list or revoke keys, log a workout, or call the rest of the API.

**Cut off a key.** The athlete revokes it in Settings, and the next request fails. Disabling or signing out the Cognito user does not stop keys, because the MCP server does not ask Cognito. Without the athlete's help, delete the items `USER#<sub>` / `MCPKEY#<id>` and `MCPKEY#<id>` / `LOOKUP` from the table. Either one is enough. The function's log names the `keyId` of each request.

**A person must prove, on staging:**

1. The smoke check passes, so `/api/mcp` reaches the MCP function and not the app's API.
2. The assistant you will use connects with a key and completes a `get_coaching_brief`.
3. After revoking the key, its next request gets 401.
4. Two test accounts see only their own data.

[Acceptance](acceptance.md#by-hand-on-staging) has the exact steps for these, together with a workout on a real phone.

## Deploy by hand

For emergencies. Needs credentials for the account, Node 22, the SAM and AWS CLIs, and `jq`. `stack.sh` shows the change set and asks first. Stop if it replaces or removes `Table`.

~~~sh
export AWS_REGION=us-east-1
export HOSTED_ZONE_ID=…            # production only
npm ci && npm run check
scripts/deploy/stack.sh staging    # or production. Uses the build that check made
scripts/deploy/app.sh staging      # build, upload, invalidate
scripts/deploy/smoke.sh staging
~~~

Pass `DOMAIN_NAME`, `APP_CLIENT_ID` and `SPOTIFY_CLIENT_ID` (`SPOTIFY_CLIENT_ID_PRODUCTION` for production) too if the environment sets them, to both `stack.sh` and `app.sh`. Leaving one out reverts it.

## Roll back

**Bad release.** Run the Deploy workflow with `environment: Production` and `ref` set to the last good commit on `main`. This rebuilds and redeploys everything, and takes as long as a normal deploy. The next merge deploys `main` again, so revert the bad commit too. Records already written stay, so older code must be able to read them. Never change what an existing sort key or schema version means.

**What older code can read.** A stored record may gain a field without breaking a rollback: the store leaves out fields it does not know (`api/src/store/stored.ts`). If the older code then rewrites that record, the field is lost. A new value of an existing field, such as another status, still breaks older code, and so does leaving out a field that it requires. Release the code that reads such a change before the code that writes it.

**Do not roll the API back past the release that added this tolerance.** Earlier code refuses a whole record with an unknown field. The first such field is `trained`, on the `DAY#` record of a workout that began offline from an older version of the plan. Code without it fails to read that day, and with it the phase and calendar around it. Once such a workout is stored, fix forward. The same goes for the faster alias change below.

**API code only, faster.** Each deploy publishes a version behind the `live` alias:

~~~sh
aws lambda list-versions-by-function --function-name <FunctionName>
aws lambda update-alias --function-name <FunctionName> --name live --function-version <version>
~~~

A version includes its environment variables. The alias now differs from the stack, so redeploy soon.

**Failed stack update.** CloudFormation restores the previous stack by itself. The app is uploaded only after the stack succeeds, so the old one stays up. If the smoke check fails, the new version is already live: roll back as above.

**App files.** The bucket keeps replaced and deleted files for 30 days. Redeploying is simpler than restoring them.

**Bad data.** There is no point-in-time restore: the owner chose to go without DynamoDB's point-in-time recovery. What exists instead:

- The table survives stack deletion and replacement, and deletion protection guards it.
- Corrections add revisions of sets and measurements, so earlier values are still in the table.
- An athlete can download their records with `GET /export`. Nothing imports that file, so putting it back means writing the items by hand.

An item that a faulty release overwrites or deletes is otherwise gone.

**Removing a stack.** Empty the bucket first, including old versions. Deleting the stack also deletes Spark's Cognito client, but keeps the table. A new stack creates an empty table, so import the old one if you need its data. To erase data for good, turn off deletion protection and delete the table by hand.

## Revoke and rotate

- **One athlete.** Disable the user or run `aws cognito-idp admin-user-global-sign-out`. Both affect every application in the shared pool. This stops refreshes. An issued ID token still works until it expires, because verification is offline. **Neither stops the athlete's MCP keys**; see [Cut off a key](#mcp-for-coaches).
- **Everyone.** Replace the app client: create one by hand, set `APP_CLIENT_ID` and redeploy. The old client is deleted, and every earlier token fails. MCP keys keep working.
- **Signing keys.** Cognito rotates them. The function fetches an unknown key on demand.
- **Deploy access.** Remove the role's trust policy statement. No AWS keys are stored in GitHub.
- The functions have no secrets of their own to rotate.
