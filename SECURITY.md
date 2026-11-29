# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/Amit590590/saafhawa/security/advisories/new)
rather than a public issue. We aim to acknowledge reports within 72 hours.

## Supported versions

Only the `main` branch (deployed at https://saafhawa.vercel.app) is supported.

## How SaafHawa protects users

- **Secrets stay on the server.** `GEMINI_API_KEY` is read from the environment by the serverless
  function and sent to Google only in the `x-goog-api-key` header by the Google Gen AI SDK. It is never
  logged, returned by any endpoint, or shipped to the browser. `.env` files are git-ignored.
- **Strict input validation** (`src/validate.js`): allow-listed enums, integer ranges, a Unicode city
  pattern that rejects markup, length caps on every free-text field, oversized chat messages rejected,
  unknown fields dropped, and an 8 KB JSON body limit (413 above it).
- **Prompt-injection hardening** (`src/prompt.js`): user text is placed in delimited data blocks the
  system instruction tells Gemini to treat as data; output must match a JSON schema and is re-validated,
  stripped of control characters and length-capped before it reaches the client.
- **No HTML injection**: the frontend builds the DOM with `textContent` only (a test fails the build if
  `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write` appear).
- **HTTP hardening**: helmet with a strict Content-Security-Policy (no inline scripts or styles,
  `frame-ancestors 'none'`), HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  a restrictive `Permissions-Policy` and same-origin COOP/CORP. The same headers are set for static
  files in `vercel.json`.
- **Abuse limits**: per-IP rate limits (120 API / 20 AI requests per 10 minutes) and timeouts on every
  upstream call.
- **Privacy**: the household profile is kept in the browser's `localStorage`; geolocation is rounded to
  ~1 km before it leaves the device and is never stored on the server.
- **Errors never leak internals**: clients get short generic messages; stack traces stay server-side.
- **Dependencies**: four small runtime dependencies plus `@google/genai`; `npm audit` is clean and
  CI runs lint, type-checks and tests on every push.
