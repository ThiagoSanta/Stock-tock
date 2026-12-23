import { defineConfig, globalIgnores } from "eslint/config";

const eslintConfig = defineConfig([
  globalIgnores([
    "dist/**",
    "build/**",
    "out/**",
    "src-tauri/**",
  ]),
]);

export default eslintConfig;
