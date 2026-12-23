import { defineConfig, globalIgnores } from "eslint/config";

const eslintConfig = defineConfig([
  globalIgnores([
    "dist/**",
    "build/**",
    "out/**",
    ".next/**",
    "src-tauri/**",
  ]),
]);

export default eslintConfig;
