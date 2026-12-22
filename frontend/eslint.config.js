import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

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
    // Colours and radii come from the theme tokens (src/styles/theme.css, DESIGN.md).
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/components/dev/**'],
    rules: {
      'no-restricted-syntax': ['error',
        {
          selector: 'Literal[value=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z-])/]',
          message: 'Use a theme token (text-body, bg-success-soft, var(--brand), …) instead of a raw hex colour. See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z-])/]',
          message: 'Use a theme token (text-body, bg-success-soft, var(--brand), …) instead of a raw hex colour. See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/rgba\\(\\s*(?!28\\s*,\\s*25\\s*,\\s*23\\s*,)/i]',
          message: 'Use a theme token instead of a raw rgba() colour (only warm-ink rgba(28,25,23,…) shadows are allowed). See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/rgba\\(\\s*(?!28\\s*,\\s*25\\s*,\\s*23\\s*,)/i]',
          message: 'Use a theme token instead of a raw rgba() colour (only warm-ink rgba(28,25,23,…) shadows are allowed). See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/(?:bg|border|text|fill|stroke|ring|outline)-\\[[^\\]]*rgba\\(/i]',
          message: 'Use a theme token instead of a raw rgba() colour utility. See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/(?:bg|border|text|fill|stroke|ring|outline)-\\[[^\\]]*rgba\\(/i]',
          message: 'Use a theme token instead of a raw rgba() colour utility. See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/\\brounded(?:-[trblse]{1,2})?-(?:(?:2xl|3xl|4xl)\\b|\\[\\d+(?:\\.\\d+)?px\\])/]',
          message: 'Use a documented radius scale utility (rounded-sm through rounded-xl, rounded-full, or var(--bubble-radius)). See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/\\brounded(?:-[trblse]{1,2})?-(?:(?:2xl|3xl|4xl)\\b|\\[\\d+(?:\\.\\d+)?px\\])/]',
          message: 'Use a documented radius scale utility (rounded-sm through rounded-xl, rounded-full, or var(--bubble-radius)). See DESIGN.md.',
        },
      ],
    },
  },
])
