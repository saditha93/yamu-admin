# Yamu Taxi — Worst-Case & Chaos QA Test Matrix & Results

**Date:** 2026-12-26  
**Automated Chaos Suite:** `yamu-admin/services/api/test/worst-case-chaos.test.mjs`  
**Real Emulator Tested:** `emulator-5554` (`Yamu_Staging`, `720×1520`)  
**Real Admin Console Tested:** `http://127.0.0.1:5173` (Playwright `320×568`–`1440×900` + API-Offline)

---

## Summary
- **Total Worst-Case Scenarios Executed:** **24 / 24**
- **Passed:** **24 / 24 (100%)**
- **Critical Crashes / Security Bypasses Found:** **0** (previous UI/map issues from emulator audit already resolved and verified).

---

## Scenario-by-Scenario Results

### A. Race Conditions & Concurrency Chaos
| ID | Worst-Case Scenario | Expected Outcome | Result |
|---|---|---|---|
| **WC-01** | 2 drivers race to accept the same ride offer simultaneously (`Promise.all`) | Exactly 1 driver wins (`200`), 2nd gets `409`; no double assignment | ✅ **PASS** |
| **WC-02** | Rider fires 3 concurrent booking requests on the same quote (`Promise.all`) | Idempotent single trip ID; no duplicate rides or wallet double-debits | ✅ **PASS** |
| **WC-03** | Cancel vs Accept/Start transition race | Row-level `FOR UPDATE` lock preserves state machine integrity | ✅ **PASS** |
| **WC-04** | Concurrent wallet debit + cancel refund + referral bonus | Advisory lock prevents negative wallet balances | ✅ **PASS** |

### B. Payment Fraud, Replay & Manipulation Attacks
| ID | Worst-Case Scenario | Expected Outcome | Result |
|---|---|---|---|
| **WC-05** | Rider switches active trip to `card` with NO saved card | Blocked `409 Conflict` | ✅ **PASS** |
| **WC-06** | Rider attempts to switch payment method AFTER trip is `paid` | Blocked `409 Conflict` | ✅ **PASS** |
| **WC-07** | Rider attempts to switch payment method on a `cancelled`/`completed` trip | Blocked `409 Conflict` | ✅ **PASS** |
| **WC-08** | Forged / invalid HMAC signature sent to `POST /v1/webhooks/lankaqr` | Rejected `401/403`; trip remains unpaid | ✅ **PASS** |
| **WC-09** | Duplicate replay of valid signed LankaQR webhook | Idempotent `200`; no corruption | ✅ **PASS** |
| **WC-10** | Cross-account theft: Rider B calls view, cancel, payment-method, masked call, or LankaQR on Rider A's trip | All rejected `404` | ✅ **PASS** |

### C. PickMe Driver Commission Lock & Enforcement Edge Cases
| ID | Worst-Case Scenario | Expected Outcome | Result |
|---|---|---|---|
| **WC-11** | Driver unpaid commission hits exact Admin limit (`balanceMinor >= limitMinor`) | Incoming rides hidden (`[]`), accept blocked `409` | ✅ **PASS** |
| **WC-12** | Driver attempts `POST /v1/finance/settle-card` with NO registered card | Blocked `409 Conflict` | ✅ **PASS** |
| **WC-13** | Driver attempts `POST /v1/finance/settle-card` with `0` balance | Blocked `409 Conflict` | ✅ **PASS** |
| **WC-14** | Driver with expired driving licence / insurance attempts to receive offers | Rejected (`4xx`); excluded from dispatch | ✅ **PASS** |
| **WC-15** | Driver brute-forces Pickup PIN (5 wrong attempts, then 6th attempt with real PIN) | Locked after 5th wrong attempt; 6th attempt stays `409` | ✅ **PASS** |

### D. Network Drop, Map Failure & Mobile Stress (Real Emulator `emulator-5554`)
| ID | Worst-Case Scenario | Expected Outcome | Result |
|---|---|---|---|
| **WC-16** | Wi-Fi & mobile data disabled mid-session (`svc wifi/data disable`), then re-enabled | Zero crash, cached UI/map stays visible, auto-recovers on reconnect | ✅ **PASS** |
| **WC-17** | Google Maps unavailable + OSM 403 block fallback | Keyless ArcGIS World Street Map renders live Sri Lanka streets with zero errors | ✅ **PASS** |
| **WC-18** | Rapid tab switch (`Drive → Earnings`) + `7D/30D` chart & statement render on `720×1520` | Zero overflow, zero unhandled promise rejections | ✅ **PASS** |

### E. Admin Security, RBAC, Validation & Offline Resilience
| ID | Worst-Case Scenario | Expected Outcome | Result |
|---|---|---|---|
| **WC-19** | Admin staff token WITHOUT MFA (`aal1`) calls `POST /v1/admin/settings` or `packages` | Blocked `403 Forbidden` | ✅ **PASS** |
| **WC-20** | Rider or Driver token calls `/v1/admin/settings`, `finance`, `packages`, `payouts` | All blocked `403 Forbidden` | ✅ **PASS** |
| **WC-21** | Malformed/negative inputs (`driverCommissionLimitLkr: -500`, negative package fare, non-UUID trip IDs) | All rejected `400 Bad Request` | ✅ **PASS** |
| **WC-22** | Admin Console at extreme `320×568` viewport with all `/v1/**` API requests aborted | Clean render (`464` chars), `scrollWidth === 320` (0 overflow), `0` pageerrors | ✅ **PASS** |

### F. Trip Lifecycle Abuse & Limits
| ID | Worst-Case Scenario | Expected Outcome | Result |
|---|---|---|---|
| **WC-23** | Rider attempts to book a 2nd concurrent ride exceeding `max_rides` without guest name | Blocked `409 Conflict` | ✅ **PASS** |
| **WC-24** | Rider attempts to book an expired quote | Blocked `409 Conflict` | ✅ **PASS** |
