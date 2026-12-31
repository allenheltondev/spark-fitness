# Acceptance

The first usable milestone is one loop: a coach publishes a plan over MCP, the athlete trains it on a phone through a dropped connection, and both see the same result. The [scenario](architecture.md#acceptance-scenario) runs automatically for two athletes. What needs AWS, a phone or a real assistant is a [checklist](#by-hand-on-staging) for a person.

**Status** • The automated suite passes. The checklist has not been carried out.

## Run it

~~~sh
npm ci
npx playwright install chromium            # once, if the browser is missing
npm run e2e -- issue-11                    # the story, about 30 seconds
npx vitest run isolation                   # every route and every tool, for two athletes
npm run check && npm run e2e               # everything
~~~

No cloud account, credentials or network are needed. `E2E_PORT` moves every port if 5173 is taken. The run writes phone screenshots to [docs/evidence/issue-11](evidence/issue-11).

`e2e/issue-11-acceptance.spec.ts` is one story in order, so a failure skips the rest. Run the file as a whole. It uses the production build with its service worker, the API and the MCP server behind one origin as deployed, the MCP SDK's client over HTTP, and keys made in Settings. Storage is in memory, sign-in is fictional, and clocks are simulated.

## What it proves

Aurora trains in pounds in Chicago, Borealis in kilograms in London. Both phones use the same phase, day, session, set and operation IDs, so only the credential tells their requests apart.

| Claim | How |
|---|---|
| A plan reaches the phone | The coach reads COACH.md and the brief, completes the profile, makes a dry run that writes nothing, publishes two weeks, and Today shows them |
| A repeated write counts once | The coach repeats a publish and a move. The phones' queues go out while every answer is lost once. Each set has one effective result |
| Training survives a dropped connection and a restart | Both go offline inside a superset, log 5, correct to 4, close the app during rest, reopen it on the same timer, and finish |
| The prescription and every observation stay | Target 5, actual 4 at revision 2, one exception, with 5 still stored as revision 1. The session keeps the prescription it began with, whatever the coach publishes later |
| App and coach see the same figures | Progress over HTTP equals `get_progress_summary` before and after a late correction, and the screen shows the coach's estimate |
| Stale edits change nothing | A coach's old revision is refused after the athlete moves a day, and the athlete's after the coach revises. Both reread and go on. The athlete's move survives the next publish |
| The coach can edit while the athlete is offline | A started day is refused or kept. A day begun offline after the coach changed it keeps the version on the phone, in the session, the calendar and `get_workout` |
| Ghost races run offline | Wednesday's squat beats Monday's by 0:40, and the recap says so |
| Athletes stay apart | Identical IDs on every surface never return the other's plan, weights, goals or time zone. An ID that only one has is unknown to the other, and nothing of theirs changes |
| Keys are limited | A read-only key cannot change plans or see private details. A revoked, expired or mixed-up key gets 401. The app's token fails at MCP, and a key fails at the API |
| Logs stay clean | The server log holds no key, subject, name or measurement |

`isolation.test.ts` in `api` and `mcp` is the exhaustive part. It sends a valid request to every route and every tool twice, with and without the other athlete on the table, and requires the same answer. A new route or tool fails the test until it has a case.

## By hand on Staging

Not covered above: Cognito, DynamoDB, CloudFront and Lambda, iOS and Android, a real assistant's behavior, and a real radio dropping out. Staging keeps its data and shows the newest pull request, so check first that the right one is deployed.

**Prepare**

- App `https://d2hnk7qnxry13.cloudfront.net`, MCP `https://d2hnk7qnxry13.cloudfront.net/api/mcp`.
- Two test accounts, A and B, in the shared pool. Use invented names, goals and weights only.
- A phone, and a computer with an MCP client that can send a header, such as Claude Code.

**1. Connect**

1. On the phone, sign in as A and add the app to the home screen. Open it from there.
2. In Settings, set the time zone and units, and add a body weight.
3. Under **MCP keys**, create `Acceptance A` with **Change plans** and **See private details**. Copy the key to the computer without posting it anywhere.
4. Connect the client:

   ~~~sh
   export SPARK_MCP_KEY='sparkmcp_…'
   claude mcp add --transport http spark-staging https://d2hnk7qnxry13.cloudfront.net/api/mcp --header 'Authorization: Bearer ${SPARK_MCP_KEY}'
   ~~~

5. Ask: *Read Spark's coach protocol and my coaching brief. What is missing before you can plan?* It should call `get_coaching_brief` and ask about gaps instead of guessing.

**2. Publish**

1. Give it made-up equipment and goals, then ask: *Plan two weeks from today with phase ID `acceptance-1`. Today: back squat 2 × 5 at RPE 7 with 90 seconds rest, then a superset of bench press 2 × 5 at RPE 8 and dumbbell row 2 × 10. Repeat it tomorrow and three more times. Show me a dry run first.*
2. Check that it runs `evaluate_workout`, shows the result, and calls `publish_phase` only after you agree.
3. On the phone, return to Today. The workout is there with the same loads.

**3. Train offline**

1. Start the workout and finish the squats. Lock the phone during one rest and unlock it: the timer must be right.
2. Turn on airplane mode. Log bench at 5. Open **Plan** and correct it to 4.
3. During the rest, swipe the app away and open it again from the home screen. The same rest continues and the set shows 4.
4. Meanwhile ask the assistant: *Change today's bench to a heavier load.* It must report that the workout has started and stays as it was.
5. Finish. The recap says `4 reps, planned 5` and counts unsent changes.
6. Turn off airplane mode with the app open. The notice goes away. Close and reopen the app: nothing is sent or shown twice.

**4. Review and revise**

1. Ask: *How did today go, compared with the plan?* It must name one exception, 5 planned and 4 done, and not guess an effort you did not enter.
2. In the recap, set that bench set to **Hard**. Ask for the bench estimate. It must match **Progress** on the phone.
3. On the phone, move tomorrow's workout by a day. Ask the assistant: *Lower bench for the rest of the phase and publish.* It must reread the phase, keep your move, and leave today unchanged.
4. Open the moved workout on the phone. It shows the new load.

**5. Second athlete**

1. In another browser, sign in as B. Today must be empty. Create `Acceptance B` and connect it as a second server.
2. Publish another plan for B under the same phase ID, `acceptance-1`, with other loads.
3. Ask each assistant for its phase, brief and records. Neither may mention the other's.
4. Compare the exports. Each must hold only its own account's data. In each browser's developer tools, copy the `authorization` header of a request to `/api/today` into a private shell variable, then run this outside the repository:

   ~~~sh
   curl -s https://d2hnk7qnxry13.cloudfront.net/api/export -H "authorization: $A_TOKEN" > a.json
   curl -s https://d2hnk7qnxry13.cloudfront.net/api/export -H "authorization: $B_TOKEN" > b.json
   ~~~

**6. Keys**

~~~sh
status() { curl -s -o /dev/null -w '%{http_code}\n' https://d2hnk7qnxry13.cloudfront.net/api/mcp \
  -H "authorization: Bearer $1" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'; }
status "$SPARK_MCP_KEY"             # 200
status sparkmcp_wrong               # 401
~~~

1. Create a key with neither box ticked and connect it. The assistant must see no publishing tool and no body metrics.
2. Revoke `Acceptance A` in Settings. `status "$SPARK_MCP_KEY"` must print 401 at once.
3. Expiry needs a 30-day wait, so make a 30-day key and run `status` with it on day 31. The suite covers it with a simulated clock.
4. In CloudWatch, the MCP function's log shows key IDs and tool names, and no key, email or training data.

**Afterwards** revoke every key, delete `a.json` and `b.json`, and record the date, commit, phone, browser and client here. Never record account details.

## Recover

| What happened | What to do |
|---|---|
| The assistant got no answer to a write | Repeat the identical request with the same `operationId`. The first result comes back |
| `revision_conflict` | Reread the phase, merge, and send a new `operationId` |
| The phone was closed, crashed or offline | Open the app on the same phone. Unsent changes go out by themselves, oldest first |
| The phone says a set changed on another device | Choose **Use mine** or **Keep the other**. Other sets are not held up |
| A change could not be saved | **Try again** or **Discard**, on the notice |
| The sign-in ended with unsent changes | The same athlete signs in on the same phone within 30 days, and they are sent |
| A key leaked | Revoke it in Settings. Without the athlete, see [Cut off a key](deployment.md#mcp-for-coaches) |
| A deploy broke the app | [Roll back](deployment.md#roll-back). A phone keeps its unsent changes meanwhile |
