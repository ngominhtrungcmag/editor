import js from "@eslint/js";
import tsPlugin from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import solidPlugin from "eslint-plugin-solid";
import typegpuPlugin from "eslint-plugin-typegpu";
import globals from "globals";

/**
 * Repository-wide lint contract. Keep this at the workspace root so an agent
 * can lint every app and package with one command.
 */
export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/out/**",
      "apps/desktop/runtime/**",
      "**/coverage/**",
      ".squad/**",
      ".agents/**",
      "apps/desktop/web/**",
      "apps/desktop/cli/**",
      "scripts/benchmarks/**",
      "archive/**",
      "*.config.js",
      "*.config.ts",
    ],
  },
  js.configs.recommended,
  {
    ...typegpuPlugin.configs.recommended,
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"],
  },
  {
    files: ["**/*.{js,jsx,mjs,cjs,ts,tsx}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        ecmaFeatures: { jsx: true },
      },
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    plugins: {
      "@typescript-eslint": tsPlugin,
      solid: solidPlugin,
    },
    rules: {
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "solid/reactivity": "off",
      "solid/no-destructure": "warn",
      "solid/jsx-no-undef": "error",
      "solid/jsx-uses-vars": "error",
      "no-redeclare": "off",
      // Existing generated/interop code uses these patterns intentionally.
      // Keep them visible to agents without making the baseline unusable.
      "no-control-regex": "warn",
      "no-empty": "warn",
      "no-useless-escape": "warn",
      "getter-return": "warn",
      "no-cond-assign": "warn",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: { "no-undef": "off" },
  },
  {
    files: ["packages/encoder/src/audio-worklet.js"],
    languageOptions: {
      globals: {
        AudioWorkletProcessor: "readonly",
        registerProcessor: "readonly",
      },
    },
  },
];
