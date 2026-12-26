// The host still checks containment, allowed names and the file revision on write.
export function definitionFile(folder: string, name: string, suffix: string) {
  const stem = name.trim()
  return folder + '/' + (stem.endsWith(suffix) ? stem : stem + suffix)
}

// The editor accepts the event map, never the surrounding settings document.
// Check structure without evaluating commands or echoing potentially private content.
export function checkHookMap(text: string): 'syntax' | 'object' | 'events' | undefined {
  let value: unknown
  try { value = JSON.parse(text) } catch { return 'syntax' }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'object'
  if (Object.entries(value).some(([event, groups]) => !event.trim() || !Array.isArray(groups))) return 'events'
}
