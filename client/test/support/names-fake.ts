import type { PeopleClient } from '../../src/acl/internal/escrow-client'
import type { MatrixGateway } from '../../src/acl/internal/matrix-client'

export const NAME_TICKET = '0123456789abcdef0123456789abcdef'

export function withNames(gateway: MatrixGateway, overrides: Partial<PeopleClient> = {}): void {
  ;(gateway as unknown as { people: Partial<PeopleClient> }).people = {
    reserveName: async () => ({ kind: 'reserved', ticket: NAME_TICKET }),
    confirmName: async () => ({ kind: 'confirmed' }),
    releaseName: async () => {},
    setNickname: async () => ({ kind: 'set' }),
    ...overrides,
  }
}
