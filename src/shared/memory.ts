export type MemoryNote = { text: string; enabled: boolean; updatedAt?: number; source?: 'manual' }
export type MemorySettings = {
  personal: MemoryNote
  project: MemoryNote
  kbIds: string[]
}
