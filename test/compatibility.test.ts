import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'

test('DSH accepts 0.3 from rc.1 including subsequent prereleases, but rejects adjacent lines', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  for (const version of ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0', '0.3.1-rc.1', '0.3.9']) {
    assert.equal(evaluatePluginCompatibility(pkg, {}, version), undefined, version)
  }
  for (const version of ['0.2.3-alpha.4', '0.3.0-beta.1', '0.4.0-alpha.1', '0.4.0', '1.0.0']) {
    assert.ok(evaluatePluginCompatibility(pkg, {}, version), version)
  }
})
