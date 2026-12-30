import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'

test('DSH accepts 0.4 from rc.1 including subsequent prereleases, but rejects adjacent lines', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  for (const version of ['0.4.0-rc.1', '0.4.0-rc.2', '0.4.0', '0.4.1-rc.1', '0.4.99']) {
    assert.equal(evaluatePluginCompatibility(pkg, {}, version), undefined, version)
  }
  for (const version of ['0.3.0-rc.4', '0.3.99', '0.4.0-beta.1', '0.4.0-rc.0', '0.5.0-alpha.1', '0.5.0', '1.0.0']) {
    assert.ok(evaluatePluginCompatibility(pkg, {}, version), version)
  }
})
