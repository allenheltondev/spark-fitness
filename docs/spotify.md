# Spotify integration decision

Issue [#17](https://github.com/allenheltondev/spark-fitness/issues/17). Researched 2026-12-30. This is an engineering reading of the terms, not legal advice. Recheck every source before shipping.

## Decision

**The private prototype is built, and may run in production for the owner and their testers.** An environment without a client ID has a silent experience and no Spotify code.

**Owner's decision, 2026-12-31:** "Spotify is good. It's not a game." The owner accepts the risk below. Spotify has not confirmed it. Later the same day the owner asked for it in production, which replaces the earlier rule that kept it out. Spotify's rules limit who may use it and forbid commercial use. They do not depend on the environment.

**Owner's decision, 2026-12-31, second round:** the audience is the owner and two people close to them. The owner asked for a connection that survives a reload, and for playlists chosen by how hard the work is. This replaces two earlier rules: that tokens stay in memory only, and that the module knows nothing about the workout. It now learns one word at a time, the mood of the coming work: first when a workout opens, and since the third round also when the effort changes in a rest. It still never acts without a tap, apart from the next decision.

**Owner's decision, 2027-01-01:** the owner asked for a mode they can turn on that switches playlists by itself when the effort changes. This replaces the rule that every command needs its own tap, for athletes who turn it on. It is off by default. Nothing in the terms listed below names this case. It does bring Spark closer to what they restrict, such as control by "biological output" and synchronizing sound with visuals, so it follows the coach's plan only, and nothing measured or animated.

The Developer Policy says "Do not create a game". It does not define a game or mention fitness. Spark has a reactive character, ghost races and records. Spotify could read that as a game.

The prototype may exist only while all of these hold:

1. The owner accepts that risk in writing. Done, above.
2. Use is personal and non-commercial. The owner and at most five allowlisted users. The owner has Premium.
3. It is off by default, behind a build flag that each environment sets for itself.
4. It remote-controls the athlete's own Spotify player. Spark streams no audio.
5. Every control is an explicit tap. The one exception is automatic switching, which each athlete turns on for themselves.
6. It meets every constraint below.

Go no further than the allowlist without written confirmation from Spotify that Spark is not a game. Drop the integration if Spotify says it is, or if Spark becomes commercial.

## The prototype

Code: `app/src/music`. Evidence: [`evidence/issue-17`](evidence/issue-17), with invented tracks and covers.

- **Settings → Music** (`/settings/music`) connects and disconnects. Spotify returns to `/settings`, the registered address, and the app opens Music from there. The player sits above the primary actions during a set, in rest and while paused. It has play or pause, next, and a link to Spotify.
- It is remote control. The Web Playback SDK is not used, so nothing is loaded from Spotify except cover art.
- `MusicPort` is the one door to Spotify. `spotify.ts` implements it with PKCE. `simulated.ts` is an invented player for tests and the playground.
- **Workout playlists.** In Settings the athlete picks one of their playlists for each mood: Easy, Working and All out. Today offers the one the workout opens with. One tap plays it on the active device. Without a device, without Premium or while Spotify is failing, the same place is a link that opens the playlist in Spotify.
- **Changing effort.** A rest before a set with another mood than the last one offers that mood's playlist, once, as a quiet row inside the player with the reason and the playlist's name. One tap switches to it. Ignored, the music plays on. Without rest between the two sets there is no offer. It is also absent when that playlist is already playing, when none was chosen, and when no device takes commands.
- **Automatic switching.** A checkbox in Settings → Music, off by default and kept encrypted with the playlist choices, so disconnecting turns it off. When on, a change of effort plays that mood's playlist without a tap, and the player says so. Spark first asks Spotify what is on, and decides on that one answer: if music is playing, it sends one command. If it is paused, or there is no device or no answer within ten seconds, the change is left to the athlete, so a playlist they start later is never replaced. It never starts paused music, never repeats a command, and never undoes what the athlete plays afterwards. If the command fails, the offer and the reason are there instead. Without a rest between two sets it switches as the next one begins. After a rest it never switches during the set.
- The mood comes from the energy the coach programmed (`app/src/workout/musicMood.ts`), never from how a set went. A warm-up set is Easy. Every other set takes the hardest energy among its block's working sets: `chill` is Easy, `excited` and `determined` are Working, `ember` and `ignition` are All out. So a block changes music at most once after its warm-up.
- **Staying connected.** The refresh token and the chosen playlist IDs are kept in the IndexedDB database `spark-music`, encrypted with AES-GCM under a key that scripts cannot export (`vault.ts`). The record opens only for the athlete who saved it. Access tokens, names, covers and what played stay in memory. This protects a copied file, not a phone someone else has unlocked or a script running in Spark's own origin.
- That database is deleted on disconnect, sign-out, a session that ended, an athlete change, a revoked or expired refresh token, and by the next launch of a build without a client ID. Where nothing can be stored, a connection lasts as long as the page.
- Tabs take turns to renew and use the newest token, because a rotated one stops working. A disconnect in one tab ends the others at their next renewal, within the hour.
- `sessionStorage` holds the verifier, `state` and the Spark subject during consent only. The subject stops one athlete from finishing another's connection.
- Spotify's consent screen always asks which account to use, so a shared phone does not silently reuse someone else's.
- Reads happen every 15 seconds, and once just after the current song should end, only with a player on screen or a playlist offered on Today. The playlist list is read when Music settings open, and once per connection when an offer needs a name, in at most four requests each. Without an answer the offer says "Your All out playlist". They back off after failures.
- Sign-out, an athlete change, a revoked session and disconnect all drop the connection.
- Training does not import the module. The app loads it beside itself, so a failure removes the player and nothing else. A test enforces the import rule.
- Podcasts and ads show no controls. Spotify asks for seeking on podcasts.

### Turn it on

`VITE_SPOTIFY_CLIENT_ID` turns it on at build time. Unset, the build has no Spotify code or UI. `simulated` uses the invented player, in development builds only. Deployments take it from the GitHub variable `SPOTIFY_CLIENT_ID`, one per environment, which does two things: it builds the prototype in, and it adds `https://accounts.spotify.com`, `https://api.spotify.com` and `https://i.scdn.co` to the content security policy. Without it both stay as they were.

Every Spark athlete in that environment sees **Settings → Music**. Only the owner and the allowlisted accounts can use it. Spotify lets anyone else sign in, then refuses their requests, and Spark says the account has no access and disconnects.

### Set it up and try it

No one has done this yet. Only the simulated player and invented answers were tested, and no browser has run the opened security policy.

**Set up once:**

1. Create an app in the [developer dashboard](https://developer.spotify.com/dashboard), for the Web API only, with the redirect URIs of the environments you use, exactly: `https://spark.readysetcloud.io/settings` for production and `https://d2hnk7qnxry13.cloudfront.net/settings` for staging. One app can hold both. The account needs Premium and multi-factor authentication. Add each tester under **User Management**, at most five besides the owner.
2. Set the variable `SPOTIFY_CLIENT_ID` in the GitHub environment `Production`, `Staging` or both. Never set it for the whole repository: that reaches production too. It is public. Never store the client secret anywhere.
3. Done: the official icon is `app/src/music/brand/spotify-icon.svg`. Attribution requires it.
4. Write the privacy policy and end user agreement before anyone else connects. Spotify requires both.

**Then**, after the next deploy of that environment (a merge to `main` for production, a pull request for staging):

1. Start music in the Spotify app. Open **Settings → Music → Connect Spotify**. Anyone connected before playlists existed must connect again, to grant the new permission.
   Choose playlists, reload, and check that Music is still connected. Then play one from Today.
2. Check play, pause and next during a set, and that the browser console shows no security policy errors. The cover host is an assumption. If covers fail, the console names the blocked host, which then belongs in `SecurityHeaders` in `template.yaml`.
3. Check no active device, airplane mode, access removed on the Spotify account page, an account without Premium, an account not on the list, and the installed app on iOS.
4. Compare each result with [Failure states](#prototype-constraints). Do not paste real tracks, covers or responses into issues, screenshots or AI tools.

For local work, register `http://127.0.0.1:5173/settings` too and open the app at that address. `localhost` is refused.

To turn it off, delete the variable and deploy again.

## What the terms say

Read from the official pages on 2026-12-30 unless listed under "Not verified".

The December 8, 2026 [announcement](https://developer.spotify.com/blog/2026-12-08-updates-to-spotify-for-developers) introduces new Terms and Policy. They take effect on January 7, 2027 for existing developers. New developers must comply from sign-up. Spark would be a new developer.

### [Developer Policy](https://developer.spotify.com/policy) (effective January 7, 2027)

- No games, including trivia quizzes. No rule addresses fitness or gamification.
- No agent or assistant. No control by "voice, eyes, haptics, or any other gesture or biological output". Read literally this is very broad. On-screen play and pause buttons are what the Design Guidelines describe.
- No synchronizing sound recordings with visual media.
- No mixing, segueing or overlapping Spotify audio with other audio.
- No integrating with streams or content from another service.
- No replacing a core Spotify experience. The app must add independent value.
- No transfer of data to another service, with narrow exceptions for the user's own data.
- No analysis of Spotify content or the service. That includes user metrics and profiles.
- No use of Spotify content to train or feed AI models.
- Streaming is for Premium subscribers only.
- Streaming apps cannot be commercial. No sale, in-app payment, advertising or sponsorship.
- Playback must show cover art, metadata and Spotify attribution. Metadata and art link back to Spotify.
- Collect only needed data. Publish a privacy policy. Offer easy disconnect. Delete personal data within five days of disconnect.

### [Developer Terms](https://developer.spotify.com/terms) (last updated December 8, 2026)

- "Streaming" includes using the platform to control a background Spotify app. **A remote-control Spark is a Streaming app.** All streaming rules apply to it.
- The license covers private personal use by the developer and end users.
- No persistent copies or databases of Spotify content. Temporary caching only, mainly metadata and art. No offline audio for Spark.
- Tokens and Spotify content must be encrypted in transit and, where stored, at rest. No client secret in distributed code. Use PKCE.
- Users must agree to an end user agreement with required Spotify terms. A privacy policy is shown before sign-up.
- The developer account needs multi-factor authentication. Security incidents are reported to Spotify within 24 hours.
- AI coding tools may receive documentation and API definitions, without retention or training. They must never receive other Spotify content. This matters for agents working in this repo.
- Spotify can terminate access without notice on suspected breach.

### Access, quotas and authorization

- [Access tiers](https://developer.spotify.com/documentation/web-api/concepts/access-tiers): the Personal tier is non-commercial. It allows the owner plus five users. The owner needs Premium. The Business tier needs a registered business, verification and approval. It does not lift the streaming commercial ban.
- [User management](https://developer.spotify.com/documentation/web-api/concepts/user-management): a user outside the allowlist can authorize, then gets 403 on API calls.
- [Quotas and rate limits](https://developer.spotify.com/documentation/web-api/concepts/quota-modes): Personal quotas are shared per developer account. 429 covers both rate limit and quota. `QUOTA_EXCEEDED` must not be retried automatically. Honor `Retry-After`.
- [Start playback](https://developer.spotify.com/documentation/web-api/reference/start-a-users-playback) and [pause](https://developer.spotify.com/documentation/web-api/reference/pause-a-users-playback): Premium only. They target the active device. Command order is not guaranteed.
- [Available devices](https://developer.spotify.com/documentation/web-api/reference/get-a-users-available-devices): some devices are not listed. Restricted devices accept no commands.
- [Scopes](https://developer.spotify.com/documentation/web-api/concepts/scopes): `user-read-playback-state` reads player state and devices. `user-modify-playback-state` controls playback.
- [PKCE flow](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow): meant for browser apps. S256 challenge, no secret. Check `state`. Access tokens last one hour.
- [Redirect URIs](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri): HTTPS, or HTTP on an explicit loopback IP. `localhost` is rejected.
- [Refresh tokens](https://developer.spotify.com/documentation/web-api/tutorials/refreshing-tokens): they expire six months after authorization. Rotation is possible. `invalid_grant` means delete and reauthorize. Network errors, 429 and 5xx keep the token.
- [Web Playback SDK](https://developer.spotify.com/documentation/web-playback-sdk): Premium only. No commercial projects without written approval. iOS has playback limits.
- [Design Guidelines](https://developer.spotify.com/documentation/design): keep artwork uncropped, uncovered and unanimated. Show the Spotify logo or icon. Link with "OPEN SPOTIFY" or "PLAY ON SPOTIFY". Play/pause alone is recommended. Restricted controls are disabled or hidden.

### Not verified

These come from background knowledge. Check them before relying on them.

- Browsers can read `Retry-After` from Spotify's answers. Without it Spark waits 60 seconds.
- `show_dialog=true` still forces the consent screen. The PKCE page does not mention it.
- A 403 without a reason means "not allowlisted" on a read and "not allowed now" on a command.
- A missing active device returns 404 with reason `NO_ACTIVE_DEVICE`. A non-Premium account returns 403 with reason `PREMIUM_REQUIRED`.
- The player's `context.uri` names the playlist that is playing. If it does not, the switch is offered although that playlist is on.
- Starting a playlist begins it again, not where it was left.
- `PUT /me/player/play` accepts a browser request with a JSON body, and starting a playlist follows the athlete's own shuffle setting.
- Keeping a playlist's ID is not keeping "Spotify Content". The Terms do not mention IDs. They forbid persistent copies of content, which they define to include playlists and metadata. Spark treats IDs as user data all the same: encrypted, and deleted on disconnect.
- The encryption-at-rest rule was read from a summary of the Terms, not word for word.
- Users remove app access from their Spotify account page. No client-side token revocation endpoint exists.
- `open.spotify.com` links open the installed app on most phones.
- Installed PWAs, especially on iOS, can lose session state across an OAuth redirect.
- Media Session, OS controls and browser audio behavior described below.

## Prototype constraints

**Playback**

- Only play, pause, next, play a chosen playlist and "Open Spotify". Each runs from its own button tap, except a switch the athlete made automatic.
- No swipe, shake, voice, heart rate or other input.
- Workout start, set results, timers, records and ghost races never start, stop, change, queue or time music. A change in the programmed effort does so only with automatic switching on.
- The playback module takes one thing from training, the mood of the coming work, and only to decide which playlist to offer or, with automatic switching on, to play. Workout code does not import it.
- Track position is used for one thing, to ask again when a song should be over.
- No visual follows track position, tempo or beat. Spark's motion is independent of music.
- Spark plays no sound while the integration is enabled.
- No automatic retry of a command. No replay of a command after reconnect or offline.
- Do not transfer playback between devices. Send commands to the active device only.

**Remote control, not in-app streaming**

The Web Playback SDK would make the browser tab the player. It needs broader scopes, carries the same commercial limits and works unevenly on phones. A locked or backgrounded tab can stop it. Remote control keeps audio in the Spotify app. The cost is that the athlete must start playback there first.

**Authorization and data**

- PKCE in the browser with a public client ID. No client secret anywhere. No Spotify calls from Lambda or MCP.
- Scopes: `user-read-playback-state`, `user-modify-playback-state` and `playlist-read-private`. No others.
- Access tokens stay in memory. The refresh token is kept encrypted, as described above. Only the one-time verifier, `state` and the Spark subject go in `sessionStorage`, deleted after exchange.
- Never put tokens or codes in logs, errors, analytics, URLs kept in history, or the service worker cache. Strip the callback query at once.
- Never read what is in a playlist, sort or score songs, or look up tempo elsewhere. Spotify forbids analysis and closed its tempo and recommendation endpoints to new apps in [November 2024](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api).
- Clear tokens, playlist choices, metadata and art on disconnect, Spark sign-out and athlete change. Abort requests in flight.
- Spotify data never reaches Spark's API, database, training history, exports, MCP tools or coach.
- Fixtures and screenshots use invented tracks and placeholder art. No real Spotify content in the repo or in AI tools.

**Interface**

- While training, music is a quiet strip without a card or outlines. It must never draw more attention than the set, the timer or their controls.
- Controls sit above primary actions, per [design](design.md). 48 px targets, keyboard access, labels, large text.
- Show art, track, artist, attribution and a link whenever playback is shown. Nothing overlaps the art.
- A Spotify failure never blocks, delays or covers logging or timers.

**Failure states**

| State | Behavior |
|---|---|
| Premium missing | Say playback control needs Premium. Hide controls. Keep "Open Spotify". |
| No active device | Say "Start music in Spotify, then tap again". Link to Spotify. |
| Spotify unreachable or failing | Say so. Drop metadata. Disable controls until a read works. |
| Restricted device or action | Disable the control. |
| Revoked or expired | Refresh once. On failure, clear and offer reconnect in Settings. Never redirect mid-workout without a tap. |
| Not allowlisted | Say this account has no access. Disconnect. |
| Rate or quota limit | Pause requests until `Retry-After`. |
| Offline | Disable controls. Drop metadata. The athlete's own player is unaffected. |

## Alternatives without integration

These are the shipped path. They need no Spotify account, tokens or review.

- **Own player.** The athlete starts any music or podcast app and switches to Spark.
- **OS controls.** Lock screen, notification, headset and watch controls belong to the playing app.
- **Open music app.** A plain link the athlete taps. No API, no tokens, no playback command. Let the athlete choose the service, or show none.
- **Silence.** Always complete. Every cue is visual and textual.

The Media Session API describes media that the page itself plays. It cannot control another app. Do not set Media Session metadata or play silent audio to claim the OS controls. Avoid sounds that interrupt or duck the athlete's player.

## Test matrix

Covered by `app/src/music/*.test.ts*`, `app/src/workout/musicMood.test.ts` and `e2e/issue-17-spotify.spec.ts`. Simulated transport, clock and credentials. No live calls. All data is invented.

| Case | Expect |
|---|---|
| Play, pause, next by tap | One command per tap. No device transfer. |
| Workout events, records, energy and ghost changes | Zero Spotify commands while automatic switching is off. |
| Automatic switching on, effort changes | One command, after a fresh read. None if paused, already on, or nothing chosen. None again for the same change. |
| Automatic switch fails | No retry. The offer and the reason appear. |
| Missing device, then device appears | Guidance shown. No automatic replay. Next tap works. |
| Restricted device | Control disabled. |
| Non-Premium | Controls hidden. Link remains. |
| Access token expiry | One refresh, one retry of the read. Commands need a new tap after failure. |
| Refresh rotation | New refresh token replaces old. |
| Reload, with or without a connection | Still connected, with the same playlists. |
| Another athlete on the same device | Opens nothing. The first athlete's record is deleted. |
| Two tabs | The newest token is used. A disconnect is never undone. |
| Playlist chosen, Today opened | Nothing plays until a tap. |
| Effort changes in a rest | One offer. No command without a tap. Ignored, nothing changes. |
| Playlist without a device | A link to the playlist in Spotify. |
| `invalid_grant` (revoked or six months) | Tokens and playlist choices cleared. Reconnect offered. Logging unaffected. |
| Refresh network error, 429 or 5xx | Token kept. Backoff. |
| Not allowlisted 403 | Disconnected with a clear message. |
| `QUOTA_EXCEEDED` | No retry before `Retry-After`. |
| Offline, then online | Controls disabled, then restored. Nothing queued. |
| `state` mismatch or denied consent | No token exchange. |
| Disconnect or athlete switch during a request | Late response discarded. Nothing from the first athlete remains. |
| Flag off | No Spotify code, requests or UI. |

## Open questions for the owner

1. Answered on 2026-12-31: the owner says it is not a game and accepts the risk.
2. Will Spark ever charge, carry ads or take sponsors? If so, drop playback. A coaching business around Spark may count.
3. Answered on 2026-12-31: yes. It is for the owner and two others.
4. Answered on 2026-12-31: no. The connection is kept, encrypted. A security review of `vault.ts` is still wanted.
5. Who writes the privacy policy and end user agreement?
6. Should the shipped app offer a music-app link at all? Which services?
