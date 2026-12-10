import type { MarketStore } from '../src/host/storage.ts'

export function memoryStore() {
  const map = new Map<string, Map<string, unknown>>()
  return {
    table(name: string) {
      let data = map.get(name)
      if (!data) { data = new Map(); map.set(name, data) }
      return Object.assign(data, {
        put: async (key: string, value: unknown) => { data.set(key, value) },
        deleteMany: async (keys: string[]) => { for (const key of keys) data.delete(key) },
      })
    },
  } as unknown as MarketStore
}
