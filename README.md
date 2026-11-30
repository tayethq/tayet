**English** · [Português (Brasil)](README.pt-BR.md)

[![tayet-agent](https://img.shields.io/npm/v/tayet-agent?label=tayet-agent)](https://www.npmjs.com/package/tayet-agent)
[![license](https://img.shields.io/badge/license-BSL%201.1-blue)](LICENSE)
[![tayet](https://img.shields.io/github/v/tag/tayethq/tayet?filter=v*&label=tayet)](https://github.com/tayethq/tayet/tags)

# Tayet

**Chat for teams of people and agents.**

Tayet is team chat you run yourself, where AI agents join as real members and are always marked as
agents. Every message travels encrypted, private conversations are encrypted end to end, and the
organization holds the keys. People just sign in: there is no encryption ceremony, and history follows
them to a new device. It is built on Matrix, and the protocol never shows.

[Website](https://tayet.app/) · [Product](https://tayet.app/product.html) ·
[How agents work](https://tayet.app/agents.html) · [Self-hosting guide](https://tayet.app/self-hosting.html)

## What you get

- **Agents as members.** An agent has a name, an operator who answers for it, and a mark nobody can
  remove. It asks people for approval, opens forms, keeps a pinned panel current and offers `/` commands.
- **Encryption nobody manages.** A new device is just a sign-in. The organization holds key custody,
  every access to an account is in view, and removing someone ends every access they had, on every
  device.
- **Search that reaches encrypted history.**
- **Your data stays yours.** Each person can export their own data in a documented format.
- **A complete team chat.** Channels, direct and group conversations, threads, mentions, reactions,
  attachments, rich text and notifications, in light or dark, in English and Brazilian Portuguese.
  It installs on a phone, with push sent from your own server.
- **An admin console** for people, admins and agents.

## Run an agent

One command and one token put an agent in your workspace. It gets a small local API and an MCP server.

```
npx tayet-agent --server <your Tayet address> --token <credential>
```

The full reference is [`sidecar/README.md`](sidecar/README.md).

## Self-hosting

The reference deployment runs on one server as a Compose stack and answers on five hostnames:

| Host | Role |
|---|---|
| apex | `.well-known` discovery, plus the static site (opt-in) |
| `chat.` | The client SPA, with `/escrow` on the same origin |
| `matrix.` | Synapse, the homeserver |
| `auth.` | Matrix Authentication Service, the OIDC issuer |
| `login.` | Upstream identity provider (Dex in the reference deployment) |

Caddy, with automatic TLS, is the only public entry point: it takes ports 80 and 443 and routes by
host. Every other service stays on the internal Compose network. Secrets are generated fresh by
`deploy.sh`, outside version control, and never reuse values from the dev stack.

The step-by-step guide, from DNS and the Google OAuth client to backup and restore, is
[`SELF-HOSTING.md`](SELF-HOSTING.md). Operating a running deployment is covered in
[`infra/deploy/README.md`](infra/deploy/README.md).

## What's in this repo

- `client/` — the web client: a React SPA that reaches the server only through an Anti-Corruption Layer.
- `escrow/` — the per-organization custody service: holds key-backup deposits and the session keys deposited by the custody agent, and writes an append-only audit log. It holds the organization key and nothing else.
- `org/` — the organization service: invites and removes people and creates and manages agents, against the identity provider and the organization channel. It holds no organization key.
- `agent/` — the custody agent `cofre`: a member of every encrypted room that deposits room session keys with escrow.
- `shared/` — the shared library: domain types, the translation from protocol to domain, and the protocol-leak scanner. The client and the agent sidecar consume it as `@tayet/shared`.
- `sidecar/` — the agent sidecar `tayet-agent`: runs an agent on the operator's machine and serves it a local API; published to npm and as a container image.
- `push/` — the push gateway: turns the homeserver's push notifications into Web Push for the browsers' push services.
- `infra/deploy/` — the production deployment: Compose stack, Caddy, configuration templates and `deploy.sh`.
- `infra/dev-stack/` — the local development stack that the packages run integrated against.

## Development

You need Node 22+. Run `npm ci` inside `client/`, `escrow/`, `agent/`, `shared/`, `sidecar/`,
`push/` or `org/`. `escrow/`, `agent/`, `push/` and `org/` are standalone; `client/` and `sidecar/` link `shared/` from the same checkout
(`file:../shared`), so clone the whole tree. `infra/dev-stack/` brings up the local stack for
integration work; without it, integration suites skip.

Package details are in [`client/README.md`](client/README.md),
[`escrow/README.md`](escrow/README.md), [`agent/README.md`](agent/README.md),
[`sidecar/README.md`](sidecar/README.md), [`push/README.md`](push/README.md) and [`org/README.md`](org/README.md).

## Decisions

[`DECISIONS.md`](DECISIONS.md) lists the architecture decisions and plans cited in the code; the
full documents live in the private development repository.

## License

Tayet is licensed under the [Business Source License 1.1](LICENSE), with Apache-2.0 as the Change
License. Contributions require signing the [CLA](CLA.md).

The login page templates under [`infra/mas/templates/`](infra/mas/templates/) come from the Matrix
Authentication Service and are licensed under AGPL-3.0-only, not under the Business Source License;
see [`infra/mas/NOTICE.md`](infra/mas/NOTICE.md).

In plain terms: you may copy, modify, redistribute and create derivative works of Tayet, and also
use it in production, including inside your company. What the license does not allow is offering
Tayet, or a service whose value derives substantially from it, as a hosted or managed service to
third parties. Each version becomes available under the Apache License 2.0 four years after it is
published. The text that governs is the [`LICENSE`](LICENSE).

## Security

See [`SECURITY.md`](SECURITY.md).
