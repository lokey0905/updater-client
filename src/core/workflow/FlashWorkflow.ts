import type { FlashTransport } from '../transports/FlashTransport'
import type { FlashOperation } from './FlashOperation'
import type { FlashWorkflowState } from './FlashWorkflowState'

export interface FlashWorkflow {
  readonly state: Readonly<FlashWorkflowState>

  run(
    transport: FlashTransport,
    operations: FlashOperation[],
    options?: { signal?: AbortSignal }
  ): Promise<void>
  cancel(): void
}
