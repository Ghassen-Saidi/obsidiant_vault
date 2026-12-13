// Use eslint-config-next's native flat configs. FlatCompat crashes on this setup
// with "Converting circular structure to JSON".
import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const config = [...coreWebVitals, ...typescript];

export default config;
