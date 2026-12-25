// Custody agent config: env-only, with NO built-in production defaults (each environment's
// wiring decides; the dev-stack injects its own in the compose file). Fail-closed by
// construction: ANY missing or malformed item brings the boot down before touching network or
// disk. In particular AGENT_STORAGE_KEY: `storageKey` is the key this agent uses to encrypt
// the crypto store. Without it, and without the SDK's password alternative (`storagePassword`),
// which this agent does not use, the store would be born IN CLEARTEXT on disk; the guardian's
// identity is never in cleartext at rest.

export interface AgentConfig {
  hsUrl: string
  tokenFile: string
  escrowUrl: string
  // Exactly 32 bytes (the initRustCrypto contract); decoded here so that the error shows up
  // at boot, not inside the wasm.
  storageKey: Uint8Array
  storeDir: string
}

function envOrThrow(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]
  if (value === undefined || value === '') throw new Error(`missing env: ${name}`)
  return value
}

export function loadConfig(env: Record<string, string | undefined>): AgentConfig {
  const rawKey = envOrThrow(env, 'AGENT_STORAGE_KEY')
  // Same base64 validation as the escrow (parseSecret): Buffer.from is too lenient for a
  // fail-closed item.
  if (rawKey.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rawKey)) {
    throw new Error('AGENT_STORAGE_KEY: not valid base64')
  }
  const storageKey = Uint8Array.from(Buffer.from(rawKey, 'base64'))
  if (storageKey.length !== 32) {
    throw new Error(`AGENT_STORAGE_KEY: expected 32 bytes, got ${storageKey.length}`)
  }
  return {
    hsUrl: envOrThrow(env, 'AGENT_HS_URL'),
    tokenFile: envOrThrow(env, 'AGENT_TOKEN_FILE'),
    escrowUrl: envOrThrow(env, 'AGENT_ESCROW_URL'),
    storageKey,
    storeDir: envOrThrow(env, 'AGENT_STORE_DIR'),
  }
}
