import js from "@eslint/js";
import globals from "globals";
import sonarjs from "eslint-plugin-sonarjs";
import tseslint from "typescript-eslint";
import vitest from "@vitest/eslint-plugin";

export default tseslint.config(
  // ENG-10145 — `tools/findings-baseline/` and `tools/quality-gates/` are
  // vendored UNCHANGED from backend, whose copy is canonical (plan 131 SP01,
  // SP02) and is not linted there either; a change is made in backend and
  // re-copied, never here. `npm run lint:eslint` lints `src/` only, so they
  // are outside it already; they are named here so a wider path cannot reach
  // them, because their spec text would trip the gate's inline-ignore
  // refusal, which reads the text of every linted file (`refusals.test.mjs`
  // holds sample ESLint directive comments inside strings).
  {
    ignores: [
      "dist/**",
      "coverage/**",
      "scripts/**",
      "postman/**",
      "tools/findings-baseline/**",
      "tools/quality-gates/**",
      // ENG-10146 — vendored unchanged from backend the same way (plan 131 SP06).
      "tools/workflow-lint/**",
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
    },
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.node,
      },
      parserOptions: {
        project: ["./tsconfig.json"],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  // Tests rely on `as any` casts when wiring mock McpServer / ApiClient stubs
  // through registerTools (the SDK types are strict and faking them with full
  // shape would add noise without catching real bugs). Relax `no-explicit-any`
  // here only; production code still enforces it.
  {
    files: ["src/__tests__/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  // ENG-10145 (plan 131, static quality gates, SP05): sonarjs `recommended`,
  // `no-console` and `no-empty` at `error`, over the files the first block
  // lints (type information comes from its `parserOptions.project`). Findings
  // that already exist live in `eslint-suppressions.json`:
  // `tools/eslint-suppressions-gate.mjs` (`npm run lint:eslint`, run by
  // `npm run lint`) runs ESLint with it applied, fails on an entry that no
  // longer occurs or that a pull request raised over its merge base, refuses
  // an inline disable of these rules, and seeds the file in CI when it is
  // absent, so it only shrinks.
  //
  // `no-console` was off (`js.configs.recommended` does not turn it on).
  // `no-empty` already arrives at `error` from `js.configs.recommended`, whose
  // `allowEmptyCatch` defaults to false; it is restated so the setting sits
  // beside the rules that share the suppressions file. A `catch` holding only
  // a comment still passes it; plan 131 SP10's ast-grep rule covers that shape.
  {
    ...sonarjs.configs.recommended,
    files: ["src/**/*.ts"],
    rules: {
      ...sonarjs.configs.recommended.rules,
      "no-console": "error",
      "no-empty": ["error", { allowEmptyCatch: false }],
      // Each rule below reports only what a rule in the first block already
      // reports, so it is off rather than counted twice.
      // `@typescript-eslint/no-unused-vars` (`error`, with the `^_` patterns)
      // reports unused locals, functions and imports.
      "sonarjs/no-unused-vars": "off",
      "sonarjs/unused-import": "off",
      // `no-var` (`error`, from typescript-eslint's eslint-recommended set)
      // reports every `var`, the only declaration this rule reads.
      "sonarjs/block-scoped-var": "off",
    },
  },
  // `src/cli.ts` is the `rockhopper-mcp` command line: its usage text and errors go to the terminal, so
  // writing to the console is its job. `no-console` is off for that file
  // alone; every other file keeps it at `error`.
  {
    files: ["src/cli.ts"],
    rules: { "no-console": "off" },
  },
  // Test files are linted for assertions that cannot fail: an assertion with
  // no matcher or on a promise nobody awaits, an assertion only inside a
  // condition or a catch, a focused test, a test with no assertion, and a
  // floating promise. The glob is the `include` of `vitest.config.ts`, less
  // `.tsx`: there are no `.tsx` files and no block above parses one. Every
  // file it matches is also in the first block, whose `parserOptions.project`
  // gives `no-floating-promises` a program to read.
  //
  // Every rule is an error: a count run found no existing hits, so none enters
  // through `eslint-suppressions.json`, which only shrinks.
  //
  // `valid-expect` `maxArgs: 2` because Vitest's `expect(actual, message)` is
  // a valid two-argument form; the plugin's default of 1 would report it.
  // `expect-expect` counts a call to `expect` or any `expect…` helper as an
  // assertion. `assert…` is left out on purpose: the `assert…` functions in
  // `src/` are production guards, not test assertions.
  {
    files: ["src/**/*.{test,spec}.ts"],
    plugins: { vitest },
    rules: {
      "vitest/valid-expect": ["error", { alwaysAwait: true, maxArgs: 2 }],
      "vitest/no-conditional-expect": "error",
      "vitest/no-focused-tests": "error",
      "vitest/expect-expect": ["error", { assertFunctionNames: ["expect", "expect*", "expect.*"] }],
      "@typescript-eslint/no-floating-promises": "error",
    },
  },
);
