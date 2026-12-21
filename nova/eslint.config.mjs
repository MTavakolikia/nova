import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

export default [
  {
    ignores: ["node_modules/**", ".next/**", "out/**", "infrastructure/**", "scripts/**", "*.config.mjs", "server/**"],
  },
  ...coreWebVitals,
  ...typescript,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "prefer-const": "error",
      // The React Compiler's strictest rules are downgraded to warnings: the
      // workspace intentionally initializes client state synchronously from
      // cookies/prefs inside effects (locale, theme, drafts). This is a
      // documented engineering decision — see docs/architecture.md.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
];
