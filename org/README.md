# @tayet/org

The organization service of an installation (ADR-118). It invites and removes people and creates,
edits, removes and reissues agents, and keeps the organization's name and logo, against the MAS admin API and
the organization channel `#all`.
It authenticates every request by token introspection against the identity provider and writes an
append-only audit log of each call. It holds no organization key and has no runtime dependency.

## Running

Requires Node 22+ (it runs from source with native type stripping; there is no build step).

```bash
npm ci
node --experimental-strip-types src/server.ts
```

When ready it prints one JSON line, `{"listening": <port>}`. `npm run check` runs typecheck, lint
and unit tests.

## Environment

| Variable | Required | Meaning |
|---|---|---|
| `ORG_STORE_DIR` | yes | Data directory: `audit.jsonl`, `exits/` (the exits job, below) and `logo/` (the organization's logo, below) |
| `ORG_INTROSPECTION_URL` | yes | Token introspection endpoint (RFC 7662) |
| `ORG_CLIENT_ID` / `ORG_CLIENT_SECRET` | yes | Introspection client credentials |
| `ORG_MAS_ADMIN_URL` | yes | MAS admin API on the internal listener |
| `ORG_MAS_ADMIN_CLIENT_ID` / `ORG_MAS_ADMIN_CLIENT_SECRET` | yes | `client_credentials` client allowed `urn:mas:admin` |
| `ORG_HS_URL` | yes | Homeserver client API, on the internal network |
| `ORG_SERVER_NAME` | yes | Server name, used for user ids and the `#all` alias |
| `ORG_PEOPLE_PROVIDER_ID` | yes | Upstream provider id of the login link created for each invited person |
| `ORG_PORT` | no | Listen port (default `0`, ephemeral) |
| `ORG_BIND` | no | Bind address (default `127.0.0.1`) |
| `ORG_CUSTODY_USERNAME` | no | The custody account, which can never be removed (default `cofre`) |

## People

`POST` and `DELETE` require a token whose MAS user has the `admin` flag; anyone else gets 403. Every call is audited
with `actor` and `target`. `GET /v1/people/me` is open to any valid token and audited as `people.me`.

| Route | Body | Result |
|---|---|---|
| `GET /v1/people/me` | none | 200 `{ admin }` for the caller |
| `POST /v1/people` | `{ email, name, kind }`, `kind` is `member` or `guest` | 201 `{ userId, kind }`, with `completed` on an existing account; 409 `{ reason: 'exists', userId, kind }` |
| `DELETE /v1/people/:userId` | none, or `{ agents: 'remove' }` or `{ agents: 'transfer', to }`; `:userId` is the URL-encoded Matrix user id | 200 `{ removed: true }`; 400 for the caller, `system` or the custody account; 404; 409 `{ reason: 'last_admin', userId }` for the last active admin; 409 `{ reason: 'operates_agents', agents }` without a body when the person operates a live agent; 409 `{ reason: 'not_member', userId }` when `to` cannot operate agents or is the person removed |

An invite creates the account, its email and its upstream link, then writes `io.tayet.member` in `#all` and, for a
member, sends the invite. A failure after that starts is a 502 `{ error: 'partial', step }`. There is no rollback:
repeat the same call. It completes what is missing and answers 201 with `completed`, a list of `email`, `link` and
`org`; `email` is the one in `io.tayet.member`. Only with nothing missing does it answer 409. A stored `kind` is never
overwritten.

The one exception is a failure adding the email, since the account could not be found again: it is deactivated once,
and audited as `people.invite.compensated`.

Removal deactivates the account without erasing it, deletes its upstream links so the email can be invited again,
and empties `io.tayet.member`.

The service writes to `#all` as `system` through a MAS personal session: 60 s TTL, scope `urn:matrix:client:api:*`,
one per operation, revoked at the end. Boot revokes any expired one left behind. Rate limits are waited out up to
20 s per write.

## Admin role

Being an organization admin is the MAS `admin` flag. All three routes require a caller with the flag (403 otherwise),
take no body, and are audited as `people.promote`, `people.demote` and `org.access`, with `actor` and `target`; the
access lists are never audited. A MAS failure is 502 `{ error: 'admin_unavailable' }`.

| Route | Result |
|---|---|
| `PUT /v1/people/:userId/admin` | 200 `{ userId, admin: true }`, idempotent; 400 `bad_target` (malformed, another server, `system`, the custody account); 409 `{ reason: 'is_agent', userId, kind: 'agent' }` for an `a-` account, before any read; 404 `not_found`; 409 `{ reason: 'not_member', userId }` for a deactivated or locked account, or one without a live `kind: member` record in `#all` (a guest, a tombstone, a legacy `{}`) |
| `DELETE /v1/people/:userId/admin` | 200 `{ userId, admin: false }`, idempotent, without reading `#all`; 400 `bad_target`; 404 `not_found`; 409 `{ reason: 'last_admin', userId }` when the target is the only active admin |
| `GET /v1/org/access` | 200 `{ admins, withoutAccess }`, sorted user ids |

`admins` are the active accounts with the flag. `withoutAccess` are the active accounts, except `system` and the
custody account, with no app session: for a person, no active OAuth2 or compat session (a MAS browser session is only
the login page); for an agent, no active personal session acting as it. The lists are read in bulk, 1000 rows per
page. The service does not filter by `#all`: the client joins the sets to its list of people.

**The last-admin guard.** MAS has no guard and no conditional write, so one in-process lock serializes demotion,
promotion and person removal, from the caller check to the write; demotion and removal recount the active admins
inside it. The guard holds only with a single `org` process.

**Recovery.** `node --experimental-strip-types src/cli.ts promote-admin <email>` applies the promotion rules without a
caller: it finds the account by email and promotes it if it is an active, live member. It prints
`<username>: promoted` or `<username>: already an admin`; a refusal is one line on stderr (`no account for this
email`, `not a member`, `deactivated or locked`, `agent`, `reserved account`) and a non-zero exit. It is audited as
`people.promote` with `actor: "deploy.sh"`. In production, `./deploy.sh promote-admin EMAIL` runs it in the container.

## Agents

`POST /v1/agents`, `PATCH /v1/agents/:userId`, `DELETE /v1/agents/:userId`,
`POST /v1/agents/:userId/reissue` and the operator's `/v1/agents/:userId/conversations` routes follow the same regime as people: the caller comes only from the
token, `:userId` is the URL-encoded Matrix user id of the target, and every call is audited with
`actor` and `target`, never the token. The token of a new or reissued agent is returned once, in
the 201, and never stored.

| Route | Who | Body | Result |
|---|---|---|---|
| `POST /v1/agents` | admin, or a member when the policy is `members` | `{ name, color?, operator? }` | 201 `{ userId, name, color, token, deviceId }` when the caller operates it; 201 `{ userId, name, color }`, with no credential and no session minted, when `operator` is someone else; 403 `{ error: 'forbidden' }` for a non-admin who names someone else as `operator`; 409 `{ reason: 'not_member', userId }` when the operator cannot operate agents; 403 `{ error: 'forbidden', reason: 'policy' }` for a non-admin when the policy is `admins`; 409 `{ reason: 'name_taken' }` |
| `PATCH /v1/agents/:userId` | admin, or its current operator in `#all` | `{ name?, color? }` | 200 `{ userId, name?, color? }`; anyone else gets 403 before any other check |
| `DELETE /v1/agents/:userId` | admin, or its current operator in `#all` | none | 200 `{ removed: true }`; anyone else gets 403 before any other check |
| `GET /v1/agents/:userId/conversations` | its current operator in `#all` | none | 200 `{ conversations: [{ id, kind, name?, members?, others? }] }`; anyone else 403 `{ error: 'forbidden' }` |
| `DELETE /v1/agents/:userId/conversations/:conversation` | its current operator in `#all` | none | 200 `{ left: true }`; 404 `not_found`; 409 `{ reason: 'busy' }`; 502 `{ error: 'partial', step: 'session' \| 'leave' }` |
| `PUT /v1/org/policy` | admin | exactly `{ agents: 'members' \| 'admins' }` | 200 with the same body, idempotent; 400 `bad_request` for any other body; 502 `admin_unavailable` when MAS or Synapse fails |
| `POST /v1/agents/:userId/reissue` | admin, the agent itself, or its current operator in `#all` | none | 201 `{ token, deviceId }` |
| `GET /v1/agents/:userId/transfer?to=<userId>` | admin | none | 200 `{ stays, leaves }` |
| `POST /v1/agents/:userId/transfer` | admin | `{ to }` | 200 `{ stays, leaves }`; the credential is revoked and `operator` is rewritten before the answer |
| `GET /v1/org/agents` | admin | none | 200 `{ agents: [{ userId, conversations, orphan }] }` |
| `GET /v1/agents/mine` | any token | none | 200 `{ agents: [{ userId, conversations, needsCredential }] }` for the agents the caller operates |

**Creation and policy.** `operator` is the Matrix user id of whoever will operate the agent, like `to` in a transfer; absent, or
equal to the caller's id, it is the caller. Only an admin names someone else. The operator must be able to operate
agents, as for a transfer: a live `kind: member` in `#all` who has joined it (a person joins `#all` when they open
Tayet for the first time) with an active account. A guest, a person who has not joined `#all` yet, an agent, and a
deactivated, locked or tombstoned account get 409 `not_member`, checked before the policy. The policy is the state
event `io.tayet.policy` in `#all`, empty state key, content `{ agents: 'members' | 'admins' }`, written only by
`system` through `PUT /v1/org/policy`. Without the event it is `members`; malformed content or an unknown value
counts as `admins`. Only a non-admin creation reads it, and a failed read is 502 with nothing created. An agent
created for someone else is in that person's `GET /v1/agents/mine` with `needsCredential: true`, and their reissue
hands them the credential. The audit gets `org.policy` with the value written, and `agents.create` carries
`operator` when it is someone else and `reason: 'policy'` on a refusal by the policy.

`stays` and `leaves` count the rooms the agent has joined, split by whether `to` has joined each one (a pending
invite does not count). A transfer `to` an account that cannot operate agents (not a live `kind: member` in `#all`
that has joined it, or a deactivated, locked or `a-` account) is 409 `{ reason: 'not_member', userId }`; to the
current operator, 409 `{ reason: 'same_operator' }`. An agent is an orphan when its operator is deactivated, locked
or missing in MAS, or a tombstone in `#all`. `needsCredential` is true when the agent has no active personal session
with a device in its scope and no expiry. `conversations` is cached in memory for 10 minutes per agent; transfer,
removal and an exit drop it, and no read in flight stores a count that a change already invalidated.

**The operator and the agent's conversations.** Only the current operator (the live record of the agent in `#all`
has `operator` equal to the caller) reads the list and takes the agent out of a conversation; the admin who does not
operate it, the agent itself, and a target that is not an agent, is absent or is a tombstone all get the same 403. The
list is read with a 60 s session of the agent, at most 4 rooms at a time, revoked at the end, ordered by `id`; `#all`
is never in it. `kind` comes only from the `io.tayet.conversation` state (`direct`, `group`, anything else
`channel`). `name` is a non-empty `m.room.name`; without it, `members` holds the other joined members that have a live
record in `#all` (person or agent), never the agent, as `{ userId, name }` by name, at most 10, and `others` counts the
rest when there is any. `:conversation` is the URL-encoded room id. The exit is a single one, in the request, under the
agent's lock: the operator is read again (403 if it changed), the room must be in the agent's `joined_rooms` and not
`#all` (else 404; a pending invite does not count), and the agent leaves as itself with `io.tayet.exit` `{ code:
'operator', person }`, the operator's user id; the cached count is dropped before the exit and again after it, whatever the outcome (so a lost answer leaves no stale count) and no exits file is written. One 429 asking
for up to 5 s waits `retry_after_ms` + 250 ms and tries once more; any other failure is 502 with the step, after which
nothing changed in the service and repeating is safe. While the agent has an exits file, the exit answers 409 `busy`
at once. The policy plays no part here, nor in the operator's PATCH and DELETE. The audit gets `agents.conversations`
and `agents.leave` with `actor` and `target`, never a conversation, its name or a member, and `by: 'admin' |
'operator'` on `agents.update` and `agents.remove`.

**Exits.** Transfer, agent removal and person removal change access in the request; then the agent leaves each room
it should no longer be in, as itself: `PUT /rooms/{id}/state/m.room.member/{agent}` with `membership: 'leave'`, no
`reason`, and `io.tayet.exit: { code, person? }` (`transfer` with the new operator's user id, `removal`, or, for the operator's single exit above, `operator` with the
operator's user id). Its
pending invites are refused the same way. The job lives in `$ORG_STORE_DIR/exits/<localpart>.json`, written atomically
and rewritten after each room; it is resumed at boot and deleted at the end. It mints a 60 s session of the agent
(revoked when replaced or done), waits `retry_after_ms` + 250 ms on 429, retries 5xx, network and MAS errors with
exponential backoff up to 60 s, and counts 403 or 404 as done. A removal deactivates the agent account (without
erasing it) only after the last exit. A new request on the same agent waits for the job in progress. No audit line
per room; no token, session id or room in a log.

## Organization name and logo

| Route | Who | Body | Answer |
|---|---|---|---|
| `GET /v1/org/profile` | anyone, no token | none | 200 `{ name, logo }`; `{ name: null, logo: null }` when never saved; 503 `profile_unavailable` until the boot read lands |
| `GET /v1/org/logo/<hash>` | anyone, no token | none | 200 with the original bytes, the format's `Content-Type` and `Cache-Control: public, max-age=31536000, immutable`; 404 for an unknown hash |
| `POST /v1/org/logo` | admin | raw bytes, `Content-Type` `image/png`, `image/jpeg` or `image/webp`, up to 1 MB | 200 `{ logo }`, the sha256 hex of the bytes; 400 `bad_request` when the signature bytes and the `Content-Type` disagree or the format is another; 413 `too_large` |
| `PUT /v1/org/profile` | admin | exactly `{ name, logo }` | 200 with the saved profile; 400 `bad_request` for a name outside 1 to 40 code points after trimming, or a `logo` that is not `null` nor an uploaded hash; 502 `admin_unavailable` when MAS or Synapse fails, and then nothing changed |

The profile is the state event `io.tayet.organization` in `#all`, empty state key, content `{ name, logo }`, written
only by `system`; writing it is the only point at which a change takes effect, and members get it by sync. The logo
bytes are kept as uploaded, never re-encoded or cropped, in `$ORG_STORE_DIR/logo/<hash>`, written atomically. An upload
stores bytes without referencing them; the save checks that the hash exists, writes the state, and then deletes every
logo file the new state does not reference. A file left by an upload that was never saved goes on the next successful
save, and at most 10 such files are kept: before an 11th is written, the oldest unreferenced one goes. The two public reads mint no MAS session and read no `Authorization`: they answer from an in-memory copy filled
by one read of the state at boot (retried every 30 s until it succeeds) and replaced by each save, which runs under its
own lock; a boot read still in flight never overwrites a save. The audit gets `org.logo` and `org.profile` with
`actor`, the outcome and, for a save, `fields` (which of `name` and `logo` changed), never the name or the hash.

`infra/dev-stack/` runs it integrated with the rest of the stack.
