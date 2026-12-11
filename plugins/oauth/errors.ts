import type { ErrorCategory } from '../../utils/telemetry-contract'

export class OAuthError extends Error {
  constructor(message: string, readonly category: ErrorCategory) {
    super(message)
  }
}
