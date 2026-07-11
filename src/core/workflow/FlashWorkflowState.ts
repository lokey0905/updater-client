import type { FlashOperation } from './FlashOperation'

export type FlashWorkflowPhase =
  | 'idle'
  | 'preparing'
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface FlashWorkflowState {
  phase: FlashWorkflowPhase
  operations: FlashOperation[]
  activeOperationId: string | null
  completedOperationIds: string[]
  errorMessage: string | null
}
