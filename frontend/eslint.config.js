import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const RGBA_CALL_RE = /(?:^|[^a-zA-Z0-9-])rgba\s*\(/i

const designPlugin = {
  rules: {
    'no-raw-rgba': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          rawRgba: 'Use a theme token (var(--shadow-…), var(--overlay), …) instead of raw rgba() or ad-hoc shadow-[...rgba(...)]. See DESIGN.md.',
        },
      },
      create(context) {
        function checkText(node, text) {
          if (RGBA_CALL_RE.test(text)) {
            context.report({ node, messageId: 'rawRgba' })
          }
        }

        return {
          Literal(node) {
            if (typeof node.value === 'string') {
              checkText(node, node.value)
            }
          },
          TemplateLiteral(node) {
            const text = node.quasis.map((q) => q.value.raw).join('__EXPR__')
            checkText(node, text)
          },
        }
      },
    },
  },
}

const CJK_GUARD_MESSAGE = 'Do not hardcode CJK characters or full-width punctuation in frontend source files. Add paired en/zh keys in src/context/LanguageContext.tsx instead.'
const CJK_SELECTORS = [
  'Literal:not([regex])[value=/[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/]',
  'TemplateElement[value.raw=/[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/]',
  'JSXText[value=/[\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]/]',
].map(selector => ({ selector, message: CJK_GUARD_MESSAGE }))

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
  // Apply design checks to all sources, and the language guard outside the translation dictionary.
  ...[true, false].map(dictionary => ({
    files: dictionary ? ['src/context/LanguageContext.tsx'] : ['src/**/*.{ts,tsx}'],
    ignores: dictionary ? [] : ['src/context/LanguageContext.tsx', 'src/**/*.test.{ts,tsx}', 'src/**/__tests__/**', 'src/components/dev/**'],
    plugins: {
      design: designPlugin,
    },
    rules: {
      'design/no-raw-rgba': 'error',
      'no-restricted-syntax': ['error',
        ...(dictionary ? [] : CJK_SELECTORS),
        {
          selector: 'Literal[value=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z-])/]',
          message: 'Use a theme token (text-body, bg-success-soft, var(--brand), …) instead of a raw hex colour. See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z-])/]',
          message: 'Use a theme token (text-body, bg-success-soft, var(--brand), …) instead of a raw hex colour. See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/\\brounded(?:-[trblse]{1,2})?-(?:(?:2xl|3xl|4xl)\\b|\\[\\d+(?:\\.\\d+)?px\\])/]',
          message: 'Use a documented radius scale utility (rounded-sm through rounded-xl, rounded-full, or var(--bubble-radius)). See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/\\brounded(?:-[trblse]{1,2})?-(?:(?:2xl|3xl|4xl)\\b|\\[\\d+(?:\\.\\d+)?px\\])/]',
          message: 'Use a documented radius scale utility (rounded-sm through rounded-xl, rounded-full, or var(--bubble-radius)). See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/\\b(?:bg-white|text-black)(?:\\/(?:\\d+|\\[[^\\]]+\\]))?(?!-)/]',
          message: 'Use a theme token (bg-background, bg-card, text-foreground, …) instead of raw bg-white or text-black. See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/\\b(?:bg-white|text-black)(?:\\/(?:\\d+|\\[[^\\]]+\\]))?(?!-)/]',
          message: 'Use a theme token (bg-background, bg-card, text-foreground, …) instead of raw bg-white or text-black. See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/\\b(?:bg|text|border(?:-[trblxyse])?|ring|outline|divide|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow)-(?:gray|slate)-\\d+(?:\\/\\d+)?\\b/]',
          message: 'Use warm stone theme tokens (text-body, text-muted-foreground, bg-paper, border-border, …) instead of cool gray-* or slate-* utilities. See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/\\b(?:bg|text|border(?:-[trblxyse])?|ring|outline|divide|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow)-(?:gray|slate)-\\d+(?:\\/\\d+)?\\b/]',
          message: 'Use warm stone theme tokens (text-body, text-muted-foreground, bg-paper, border-border, …) instead of cool gray-* or slate-* utilities. See DESIGN.md.',
        },
        {
          selector: 'Literal[value=/(?:^|[^a-zA-Z0-9-])(?:rgb|hsl|hsla|oklch)\\s*\\(/i]',
          message: 'Use a theme token (var(--…)) instead of raw rgb(), hsl(), or oklch() color functions. See DESIGN.md.',
        },
        {
          selector: 'TemplateElement[value.raw=/(?:^|[^a-zA-Z0-9-])(?:rgb|hsl|hsla|oklch)\\s*\\(/i]',
          message: 'Use a theme token (var(--…)) instead of raw rgb(), hsl(), or oklch() color functions. See DESIGN.md.',
        },
      ],
    },
  })),
])
