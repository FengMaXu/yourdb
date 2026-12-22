import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

const WARM_INK_RGBA_RE = /^rgba\s*\(\s*28\s*,\s*25\s*,\s*23\s*,/i
const RGBA_CALL_RE = /rgba\s*\(/gi
const TAILWIND_SHADOW_SPAN_RE = /(?:^|[\s:])!?(?:(?:inset-|drop-|text-)?shadow-\[[^\]]*\]|\[(?:box-shadow|text-shadow):[^\]]*\])/gi
const DROP_SHADOW_FN_RE = /drop-shadow\((?:[^()]*|\([^()]*\))*\)/gi
const SHADOW_STYLE_PROPS = new Set(['boxShadow', 'textShadow', 'WebkitBoxShadow', 'box-shadow', 'text-shadow'])
const FILTER_STYLE_PROPS = new Set(['filter', 'WebkitFilter'])

function findSpans(text, pattern) {
  const spans = []
  pattern.lastIndex = 0
  let match
  while ((match = pattern.exec(text)) !== null) {
    spans.push([match.index, match.index + match[0].length])
  }
  return spans
}

function isInsideSpans(index, spans) {
  return spans.some(([start, end]) => index >= start && index < end)
}

function getEnclosingStylePropertyName(node) {
  let curr = node
  while (curr && curr.parent) {
    const parent = curr.parent
    if (parent.type === 'ConditionalExpression' && (parent.consequent === curr || parent.alternate === curr)) {
      curr = parent
      continue
    }
    if (parent.type === 'LogicalExpression' && parent.right === curr) {
      curr = parent
      continue
    }
    if (parent.type === 'TSAsExpression' || parent.type === 'TSSatisfiesExpression' || parent.type === 'TSNonNullExpression') {
      curr = parent
      continue
    }
    if (parent.type === 'Property' && parent.value === curr) {
      if (!parent.computed && parent.key.type === 'Identifier') {
        return parent.key.name
      }
      if (parent.key.type === 'Literal' && typeof parent.key.value === 'string') {
        return parent.key.value
      }
    }
    break
  }
  return null
}

const designPlugin = {
  rules: {
    'no-raw-rgba': {
      meta: {
        type: 'problem',
        schema: [],
        messages: {
          rawRgba: 'Use a theme token instead of a raw rgba() colour (only warm-ink rgba(28,25,23,…) shadows are allowed). See DESIGN.md.',
        },
      },
      create(context) {
        function checkText(node, text) {
          RGBA_CALL_RE.lastIndex = 0
          if (!RGBA_CALL_RE.test(text)) return

          const propName = getEnclosingStylePropertyName(node)
          const isShadowStyleProp = propName !== null && SHADOW_STYLE_PROPS.has(propName)
          const filterDropShadowSpans = propName !== null && FILTER_STYLE_PROPS.has(propName)
            ? findSpans(text, DROP_SHADOW_FN_RE)
            : []
          const tailwindShadowSpans = findSpans(text, TAILWIND_SHADOW_SPAN_RE)

          RGBA_CALL_RE.lastIndex = 0
          let match
          while ((match = RGBA_CALL_RE.exec(text)) !== null) {
            const idx = match.index
            const isWarmInk = WARM_INK_RGBA_RE.test(text.slice(idx))
            const isShadowContext = isShadowStyleProp
              || isInsideSpans(idx, tailwindShadowSpans)
              || isInsideSpans(idx, filterDropShadowSpans)

            if (!isWarmInk || !isShadowContext) {
              context.report({ node, messageId: 'rawRgba' })
              return
            }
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
      ],
    },
  })),
])
