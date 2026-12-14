// @ts-check
import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

// Linting here is for correctness, not style: handlers are async functions
// that read and write entities through `context`, so the rules that earn
// their keep are the type-aware ones that catch unawaited promises.
// Type-aware rules need the generated types, so run `pnpm codegen` first.
export default defineConfig(
  // Generated or vendored: not ours to fix. `envio-env.d.ts` is rewritten by codegen.
  // `.claude/` holds agent worktrees, each a full copy of the repo; flat config
  // does not skip dot-directories or read `.gitignore`, so it must be named.
  // Keep `exclude` in tsconfig.eslint.json in step with this list.
  globalIgnores([
    '.envio/',
    'generated/',
    'abis/',
    'build/',
    'coverage/',
    'data/',
    'node_modules/',
    '.claude/',
    'envio-env.d.ts',
  ]),
  eslint.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        project: './tsconfig.eslint.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
    rules: {
      // Part of recommendedTypeChecked already; listed so they cannot be
      // dropped by a preset change without someone noticing.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',

      // Off: Envio handlers are registered as async functions, and many only
      // call the synchronous `context.Entity.set()`. Flagging those is noise,
      // and it is the opposite mistake (a promise left unawaited) that loses
      // writes; that one is covered by the rules above.
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    // CommonJS files (none in src; test helpers may need one to reach Node's
    // own loader). Declares the module-scope names `no-undef` would reject.
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        module: 'writable',
        exports: 'writable',
        require: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
);
