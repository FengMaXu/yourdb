import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const RAW_HEX_SELECTORS = [
  {
    selector: 'Literal[value=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z-])/]',
    message: 'Use a theme token (text-body, bg-success-soft, var(--brand), …) instead of a raw hex colour. See DESIGN.md.',
  },
  {
    selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z-])/]',
    message: 'Use a theme token (text-body, bg-success-soft, var(--brand), …) instead of a raw hex colour. See DESIGN.md.',
  },
]

const CJK_GUARD_MESSAGE = 'Do not hardcode CJK characters or full-width punctuation in frontend source files. Add paired en/zh keys in src/context/LanguageContext.tsx instead.'

const CJK_SELECTORS = [
  {
    selector: 'Literal:not([regex])[value=/[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/]',
    message: CJK_GUARD_MESSAGE,
  },
  {
    selector: 'TemplateElement[value.raw=/[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/]',
    message: CJK_GUARD_MESSAGE,
  },
  {
    selector: 'JSXText[value=/[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/]',
    message: CJK_GUARD_MESSAGE,
  },
]

export default defineConfig([
  globalIgnores(['dist', 'release/**', 'release2/**', 'release-final/**', 'release-manual/**', 'rel-*/**', 'electron-host/main.cjs', 'electron-host/metadata-worker.cjs', 'electron-host/mcp-mysql.cjs']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    rules: {
      // The renderer does not follow the React Compiler's purity/effect model,
      // so these diagnostics are off.
      'react-hooks/immutability': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react-refresh/only-export-components': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // Colours come from the theme tokens (src/styles/theme.css, DESIGN.md), never a raw hex.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/components/dev/**'],
    rules: {
      'no-restricted-syntax': ['error', ...RAW_HEX_SELECTORS],
    },
  },
  {
    // UI copy must be localized via src/context/LanguageContext.tsx, never hardcoded in CJK.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/context/LanguageContext.tsx', 'src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/components/dev/**'],
    rules: {
      'no-restricted-syntax': ['error', ...RAW_HEX_SELECTORS, ...CJK_SELECTORS],
    },
  },
])
