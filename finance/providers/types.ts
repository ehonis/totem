import type { FinanceData, LinkKind } from '../../web/src/finance/types.ts'

// Keep sync checkpoints alongside the private connection, outside dashboard DTOs.
export interface ProviderData extends FinanceData {
  cursor?: string
}

export interface FinanceProvider {
  start(kind: LinkKind, accessToken?: string): Promise<{ url: string; token: string }>
  finish(token: string, update: boolean): Promise<'pending' | 'updated' | 'closed' | { accessToken: string; itemId: string; name: string }>
  read(accessToken: string, kind: LinkKind, institutionId: string, previous: ProviderData): Promise<ProviderData>
}

// Only fixed, owner-facing messages may cross the provider boundary.
export class ProviderError extends Error {}
