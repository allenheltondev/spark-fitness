# Offline training

The athlete trains against a copy on the phone. Every change is applied there first, by the same state machine the API's contract uses (`@spark/domain`), then queued and sent. A connection is never needed to log a set.

| Part | Role |
| --- | --- |
| `engine.ts` | Sessions known here, the queue, replay and reconciliation. No React. |
| `source.ts` | The `DataSource` screens use: network first, then the stored copy, with unsent work laid over either. |
| `store.ts` | One IndexedDB database per athlete, `spark:<subject>`: `reads`, `sessions`, `queue`. |
| `accounts.ts` | Which athletes have a database here, and when it goes. |
| `public/sw.js` | The app shell. It never sees training data. |

Works without a connection: Today, a cached workout, starting, logging, correcting, undoing, pausing, finishing and the recap. Needs one: signing in, moving or skipping a workout, the profile and progress.

Block start times are recorded here, when a block is first worked, and travel with the queued cursor, finish and leave. A block's finish is the time of its last set, so a correction cannot leave it stale. Ghost benchmarks are fetched when a workout is cached, and the race is computed on the phone by `ghostRace` from `@spark/analytics`, so it runs without a connection. Unsent pauses count at once.

## Replay

The queue is sent on launch, on `online`, when the app becomes visible, after each change, and after a failure at 3, 10, 30 and then every 60 seconds. It runs on every page.

- Oldest first. A start comes before everything else in its session. A set's changes keep their order, and a set never waits for another set.
- An entry keeps its operation ID until it is answered, so sending it again has no further effect.
- No answer stops the pass. A 5xx answer only holds back that set or session.
- A 401 stops everything and asks for a sign-in. The queue stays.
- The access token must name the athlete who owns the queue (`AuthProvider`). A different or unreadable one counts as none.
- If the API answers a start with a session that already existed, queued changes, results and the open page move to that session's ID in one transaction.

## Reconciliation

| The API says | What happens |
| --- | --- |
| Applied | The entry goes. Later changes to that set take the returned revision. |
| Stale set, and the server's revision is the last one this device wrote | Sent again on that revision. |
| Stale set, same performance on both sides | Dropped without a question. |
| Stale set, different performance | Nothing is overwritten. The athlete sees both. That set waits, others go on. **Use mine** sends the full final version on the current revision. **Keep the other** drops it. Correcting the set again also answers it. |
| Changed elsewhere, and already reread here, while the athlete had that set open in a drawer | The save builds on what the drawer showed, so it counts as stale and is put to the athlete the same way. |
| Stale pause, resume, finish or leave | Sent again on the current revision. |
| Mood changed elsewhere | The other choice stays, and the athlete is told. |
| Stale position or timer | The later one wins. If it is the other device's, a notice says so. |
| 4xx for any other reason | Set aside, with the reason, **Try again** and **Discard**. |
| 4xx for a position, or a pause of a session that is over | Dropped. No training result is lost. |

Deadlines are absolute. After a relaunch the rest shows what is left, or that it is done. Time passing never logs a set.

A set logged elsewhere before the athlete gets to it is no conflict. Rereads of the workout show it as done, and training goes on with the next open set.

## Accounts

Signing out first tries to send what is left, for up to 8 seconds. If something remains, a dialog lists it, and the athlete stays signed in or deletes it. Then the database goes.

A session can also end without that dialog, for example when it is revoked. Deleting unsent sets then would lose training without asking. So a database with unsent changes stays for up to 30 days, closed to anyone else because the store only opens the signed-in athlete's. The owner's next sign-in sends it, with a notice. A database with nothing unsent is deleted at once. That is decided by what the database itself last said, not by what this visit sent. If it could not be read, or could not be read since, it counts as holding unsent changes and stays just as long. The notice then says that earlier changes may be waiting, and signing out asks first. The data is not encrypted, so someone with access to the unlocked device's browser storage could read it.

## App shell

`vite.config.ts` writes the list of built files and a digest of them into `sw.js`. A new build gets its own cache, waits in the background, and takes over at the next launch or return to Today. It then deletes the old cache. `/api`, `/mcp`, `/.well-known`, other origins, writes and anything with an `Authorization` header are left to the browser.

`VITE_E2E_AUTH=dev` with `VITE_AUTH_MODE=local` puts fictional sign-in into a production build, for the offline and acceptance specs in `e2e/` only. It must be set in the build's own environment, and it is never set for a deployment.
