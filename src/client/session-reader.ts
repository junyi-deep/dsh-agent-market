import type { Message, Outcome } from '../shared/contracts.ts'

export type ReaderFilter = 'all' | 'dialogue' | 'changes'

export function matchingMessages(messages: Message[], filter: ReaderFilter, search: string) {
  const needle = search.trim().toLocaleLowerCase()
  if (!needle && filter === 'all') return messages
  return messages.filter(message => {
    if (filter === 'dialogue' && message.role !== 'user' && message.role !== 'assistant') return false
    if (filter === 'changes' && message.role !== 'change') return false
    return !needle || message.text.toLocaleLowerCase().includes(needle) || message.label?.toLocaleLowerCase().includes(needle)
  })
}

// The host sends opaque offsets. Never download a partial export or loop on a stale cursor.
export async function readExport(load: (offset: number) => Promise<Outcome>, signal: AbortSignal) {
  const chunks: string[] = []
  let offset = 0
  for (;;) {
    signal.throwIfAborted()
    const chunk = await load(offset)
    signal.throwIfAborted()
    if (chunk.body === undefined) throw new Error('Incomplete Markdown export')
    chunks.push(chunk.body)
    if (chunk.next == null) return chunks.join('')
    if (chunk.next <= offset) throw new Error('Invalid Markdown export offset')
    offset = chunk.next
  }
}
