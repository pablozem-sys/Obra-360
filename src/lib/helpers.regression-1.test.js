// Regression: ISSUE-004 — formatCLP mostraba negativos como "$-1.701.572"
// Found by /qa on 2026-12-01
// Report: .gstack/qa-reports/qa-report-vaion-app-2026-12-01.md
import { describe, it, expect } from 'vitest'
import { formatCLP } from './helpers'

describe('formatCLP', () => {
  it('pone el signo negativo antes del $', () => {
    expect(formatCLP(-1701572)).toBe('-$1.701.572')
  })
  it('no cambia los positivos ni el cero', () => {
    expect(formatCLP(1701572)).toBe('$1.701.572')
    expect(formatCLP(0)).toBe('$0')
  })
  it('null/undefined siguen siendo guión', () => {
    expect(formatCLP(null)).toBe('—')
    expect(formatCLP(undefined)).toBe('—')
  })
})
