# Krikbuzz Live — Security Hardening

[Roadmap](ROADMAP.md) · [Final Report](FINAL_REPORT.md)

| ID | Priority | Area | Change | Status |
| --- | --- | --- | --- | --- |
| SEC-01 | P1 | Auth rate limiting | Shared Redis sliding-window auth rate limiter + `trust proxy` + Nginx `X-Real-IP`/`X-Forwarded-For` forwarding | Implemented & compiled |
| SEC-02 | P1 | Push SSRF protection | Separate IPv4/IPv6 `BlockList`, mapped-IPv6 check, literal-IP rejection, exact host allowlist, pinned DNS agent | Verified (`tests/unit/push.test.ts` 14/14) |
| SEC-03 | P1 | AI moderation safety | Closed category enum, contradiction rejection, fail-closed 503 policy, zero raw rejected text logged | Verified (`tests/unit/ai.test.ts` pass) |
| SEC-04 | P1 | Scale Redis enforcement | `SCALE_MODE=true` requires `REDIS_ENABLED=true` and `PING` + `PSUBSCRIBE` before listening | Verified (`config.test.ts` + Compose YAML) |
| SEC-05 | P2 | HTTP headers & CSP | `X-Frame-Options: DENY`, `Permissions-Policy`, strict CSP (`script-src 'self'`, external `/theme-init.js`, zero inline JS) | Implemented & built |
| SEC-06 | P2 | WS origin & frame caps | Exact origin check, `maxPayload: 1024`, read-only socket enforcement, public evaluator compatibility preserved | Retained & verified |
| SEC-07 | P2 | Container least privilege | Multi-stage Dockerfile (`USER node`), `no-new-privileges:true`, tests/docs excluded from runtime stage | Implemented (`docker compose config` pass) |
| SEC-08 | P2 | Secret hygiene | `.env` excluded from Git, never logged or included in `/api/ops/status`, `/api/ai/status`, or reports | Verified |
| SEC-09 | P2 | Offline cache privacy | `sw.js` precaches static shell + `/theme-init.js` only; zero `/api/*` or token caching | Verified (`dist/sw.js` inspected) |
