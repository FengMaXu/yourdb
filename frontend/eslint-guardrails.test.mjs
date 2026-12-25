import { describe, expect, it } from 'vitest'
import { ESLint } from 'eslint'

const frontendDir = import.meta.dirname ?? process.cwd()
const eslint = new ESLint({ cwd: frontendDir })

async function lintSource(code, filePath = 'src/Guard.tsx') {
  const [result] = await eslint.lintText(code, { filePath })
  return result.messages.filter((m) => m.severity === 2)
}

describe('frontend ESLint design-system guardrails', () => {
  it('rejects inline text color using warm-ink rgba()', async () => {
    const errors = await lintSource(
      'export const Color = () => <div style={{color:"rgba(28,25,23,0.5)"}}/>;',
    )
    expect(errors.map((e) => e.ruleId)).toContain('design/no-raw-rgba')
  })

  it.each([
    ['inline backgroundColor', 'export const C = () => <div style={{ backgroundColor: "rgba(28,25,23,0.5)" }} />;'],
    ['inline template literal color', 'export const C = (a: number) => <div style={{ color: `rgba(28,25,23,${a})` }} />;'],
    ['inline gradient', 'export const C = () => <div style={{ backgroundImage: "linear-gradient(rgba(28,25,23,0.5), transparent)" }} />;'],
    ['SVG fill attribute', 'export const C = () => <svg fill="rgba(28,25,23,0.5)" />;'],
    ['Tailwind bg arbitrary rgba', 'export const C = () => <div className="bg-[rgba(28,25,23,0.5)]" />;'],
    ['Tailwind from arbitrary rgba', 'export const C = () => <div className="from-[rgba(28,25,23,0.5)]" />;'],
    ['Tailwind arbitrary color property', 'export const C = () => <div className="[color:rgba(28,25,23,0.5)]" />;'],
    ['mixed valid shadow and invalid text color', 'export const C = () => <div className="shadow-[0_1px_2px_rgba(28,25,23,0.12)] text-[rgba(28,25,23,0.5)]" />;'],
    ['non-warm-ink Tailwind shadow', 'export const C = () => <div className="shadow-[0_1px_2px_rgba(0,0,0,0.12)]" />;'],
    ['non-warm-ink inline boxShadow', 'export const C = () => <div style={{ boxShadow: "0 1px 2px rgba(194,65,12,0.14)" }} />;'],
  ])('rejects raw rgba() in %s', async (_label, code) => {
    const errors = await lintSource(code)
    expect(errors.map((e) => e.ruleId)).toContain('design/no-raw-rgba')
  })

  it.each([
    ['Tailwind warm-ink shadow', 'export const C = () => <div className="rounded-xl shadow-[0_1px_2px_rgba(28,25,23,0.12)]" />;'],
    ['Tailwind variant multi-layer warm-ink shadow', 'export const C = () => <div className="hover:shadow-[0_1px_2px_rgba(28,25,23,0.04),0_8px_24px_-16px_rgba(28,25,23,0.18)]" />;'],
    ['Tailwind drop-shadow warm-ink', 'export const C = () => <div className="drop-shadow-[0_4px_12px_rgba(28,25,23,0.2)]" />;'],
    ['Tailwind template literal warm-ink shadow', 'export const C = (extra: string) => <div className={`shadow-[0_1px_2px_rgba(28,25,23,0.12)] ${extra}`} />;'],
    ['inline boxShadow warm-ink', 'export const C = () => <div style={{ boxShadow: "0 1px 2px rgba(28, 25, 23, 0.12)" }} />;'],
    ['inline filter drop-shadow warm-ink', 'export const C = () => <div style={{ filter: "drop-shadow(0 2px 4px rgba(28, 25, 23, 0.2))" }} />;'],
  ])('rejects raw rgba() shadows in %s', async (_label, code) => {
    const errors = await lintSource(code)
    expect(errors.map((e) => e.ruleId)).toContain('design/no-raw-rgba')
  })

  it('allows semantic elevation and surface tokens', async () => {
    const good = await lintSource('export const C = () => <div className="rounded-xl bg-background text-foreground shadow-card hover:shadow-card-hover z-modal" />;')
    expect(good).toEqual([])
  })

  it.each([
    ['bg-white', 'export const C = () => <div className="bg-white" />;'],
    ['bg-white/85', 'export const C = () => <div className="bg-white/85" />;'],
    ['text-white', 'export const C = () => <span className="text-white" />;'],
    ['text-black', 'export const C = () => <span className="text-black">hi</span>;'],
    ['bg-black/20', 'export const C = () => <div className="bg-black/20" />;'],
    ['border-white/15', 'export const C = () => <div className="border-white/15" />;'],
    ['fill-white', 'export const C = () => <svg className="fill-white" />;'],
    ['template literal bg-white', 'export const C = (x: string) => <div className={`bg-white ${x}`} />;'],
  ])('rejects hardcoded white/black utility %s', async (_label, code) => {
    const errors = await lintSource(code)
    expect(errors.map((e) => e.ruleId)).toContain('design/no-hardcoded-white-black')
  })

  it.each([
    ['cool gray-* utility', 'export const C = () => <span className="text-gray-500">hi</span>;'],
    ['cool slate-* utility', 'export const C = () => <div className="bg-slate-100" />;'],
    ['raw rgb() function', 'export const C = () => <div style={{ color: "rgb(0, 0, 0)" }} />;'],
    ['raw hsl() function', 'export const C = () => <div style={{ color: "hsl(0, 0%, 50%)" }} />;'],
    ['raw oklch() function', 'export const C = () => <div style={{ color: "oklch(0.5 0.1 20)" }} />;'],
  ])('rejects off-token color in %s', async (_label, code) => {
    const errors = await lintSource(code)
    expect(errors.map((e) => e.ruleId)).toContain('no-restricted-syntax')
  })

  it('rejects arbitrary z-[…] classes and allows coordinated z-index tokens', async () => {
    const bad = await lintSource('export const C = () => <div className="z-[2000]" />;')
    expect(bad.map((e) => e.ruleId)).toContain('design/no-arbitrary-z-index')

    const good = await lintSource('export const C = () => <div className="z-modal z-preview" />;')
    expect(good).toEqual([])
  })

  it('rejects off-scale radius utilities and allows documented scale utilities', async () => {
    const bad = await lintSource('export const C = () => <div className="rounded-2xl rounded-[20px]" />;')
    expect(bad.map((e) => e.ruleId)).toContain('no-restricted-syntax')

    const good = await lintSource('export const C = () => <div className="rounded-xl rounded-full" />;')
    expect(good).toEqual([])
  })
})
