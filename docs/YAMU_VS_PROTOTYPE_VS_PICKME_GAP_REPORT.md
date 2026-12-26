# Yamu Taxi — Full 3-Way Comparison & Gap Report
**Current App vs. Approved Ceylon Heritage Prototype vs. PickMe Production (Sri Lanka)**

**Last Updated:** 2026-12-26  
**Scope:** Rider App (`yamu-rider` `384f218`), Driver App (`yamu-driver` `f308742`), Admin Console & API (`yamu-admin` `4534eae`).  
**Companion Master Doc:** See [PROJECT_STATUS_AND_ROADMAP.md](./PROJECT_STATUS_AND_ROADMAP.md) for all Phase 1–5 statuses, ADRs, and full TODO checklist.

---

## 1. Executive Scorecard

| Dimension | Approved Prototype | **Yamu Current** | PickMe Production | Verdict |
|---|---|---|---|---|
| **Rider Core Booking & Maps** | 9.5 / 10 | **9.2 / 10** | 9.5 / 10 | Nearby drivers + ETA, batch fares, multi-stop, landmarks, Google + OpenMap fallback all live. |
| **Driver Cockpit & PickMe Rules** | 9.4 / 10 | **9.2 / 10** | 9.3 / 10 | Map, earnings pill, surge zones, quests, On My Way, back-to-back, photos, sound alerts, and unpaid commission lock all live. |
| **Admin Operations Console** | 9.4 / 10 | **9.5 / 10** | 9.5 / 10 | Exceeds prototype on RBAC/MFA, audit log, live fleet map, polygon geofences, zero-hardcoding settings, payouts, wallet, refunds. |
| **Payments (Sri Lanka)** | 9.0 / 10 | **9.0 / 10** | 9.6 / 10 | Cash, Card (saved-card gate + PayPal card-first), LankaQR (awaiting bank keys), Wallet, in-ride payment switching, and driver commission settlement live. |
| **Auth & Comms** | 9.2 / 10 | **8.4 / 10** | 9.4 / 10 | Email OTP + persistent login + Biometrics + Passkeys + in-app chat live; `+94` SMS OTP and masked calling remain. |

---

## 2. Feature-by-Feature Matrix

### A. Rider App
| Feature | Prototype | Yamu Current | PickMe Production | Status |
|---|---|---|---|---|
| Map-first home + overlapping sheet | Yes (`65%` draggable) | **Yes** (`48%` map + sheet) | Yes (`65%` draggable) | **Polish (P1):** Gesture-draggable snap sheet |
| Unified map + side-by-side batch vehicle fares | Yes | **Yes** | Yes | ✅ **Done** |
| Free-Map Fallback (OSRM + Nominatim + Leaflet, clean UI) | Suggested | **Yes** (5s auto-failover) | Proprietary / Google | ✅ **Exceeds Prototype** |
| Nearby live driver icons + pre-booking Pickup ETA | Yes | **Yes** (`GET /v1/drivers/nearby`) | Yes | ✅ **Done** |
| Quick Pickup Landmarks + Named Recent & Saved Places | Yes | **Yes** | Yes | ✅ **Done** |
| Multi-stop rides (up to 3) & live route editing | Yes | **Yes** | Yes | ✅ **Done** |
| Scheduled rides & Guest booking (up to 3 active slots) | Yes | **Yes** | Yes | ✅ **Done** |
| Driver portrait & vehicle photo + plate on arrival | Yes | **Yes** | Yes | ✅ **Done** |
| Payment Methods (Cash, Card, LankaQR, Wallet) | Yes | **Yes** (LankaQR ready for keys) | Yes | ✅ **Done** (local PayHere P0) |
| Saved-Card Gate + In-Ride Payment Switching | Yes | **Yes** (`POST /v1/trips/:id/payment-method`) | Yes | ✅ **Done** |
| Push sound alerts (assigned / arrived / completed) | Yes | **Yes** | Yes | ✅ **Done** |
| Multi-language (English / Sinhala / Tamil) | Yes | **Yes** | Yes | ✅ **Done** |
| `+94` SMS / WhatsApp OTP | Future | Email OTP + Biometrics + Passkeys | Yes | 🔴 **Gap (P0)** |
| Privacy-Masked In-Trip Voice Calling | Yes | In-app chat only | Yes | 🟠 **Gap (P1)** |
| 1-Tap "Report Issue / Lost Item" on past receipt | Partial | Admin Support exists | Yes | 🟠 **Gap (P1)** |

### B. Driver App
| Feature | Prototype | Yamu Current | PickMe Production | Status |
|---|---|---|---|---|
| Always-visible cockpit map + floating Today Earnings pill | Yes | **Yes** | Yes | ✅ **Done** |
| Heads-up push sound/vibration offer alerts + countdown ring | Yes | **Yes** | Yes | ✅ **Done** |
| Compact map visible during 4-digit auto-submit Pickup PIN | Yes | **Yes** | Yes | ✅ **Done** |
| Daily Quest progress bar & Document Expiry nudges | Yes | **Yes** (Admin-configurable) | Yes | ✅ **Done** |
| "On My Way" destination filter & Back-to-Back queue | Yes | **Yes** (wired in dispatch) | Yes | ✅ **Done** |
| Demand / Surge zones on Driver map | Yes | **Yes** | Yes | ✅ **Done** |
| Driver portrait & vehicle photo upload | Yes | **Yes** | Yes | ✅ **Done** |
| Commission & Payout Card registration | Yes | **Yes** | Yes | ✅ **Done** |
| **PickMe Unpaid Commission Lock (hide rides until paid)** | Yes | **Yes** (Admin limit + 1-tap card settle) | Yes | ✅ **Done** |
| LankaQR display for rider + receipt confirmation | Yes | **Yes** | Yes | ✅ **Done** |
| Net earnings highlighted on full-bleed offer takeover | Yes | Gross fare shown | Yes | 🎨 **Polish (P1)** |
| 7-day / 30-day earnings chart & downloadable statement | Yes | Today + history + ledger | Yes | 🟠 **Gap (P1)** |

### C. Admin Console & Operations
| Feature | Prototype | Yamu Current | PickMe Production | Status |
|---|---|---|---|---|
| Overview KPIs + 7-day SVG sparklines + Global Quick Search | Yes | **Yes** | Yes | ✅ **Done** |
| Live Fleet Map (`<60s` GPS, category filter) | Yes | **Yes** (`FleetMap.tsx`) | Yes | ✅ **Done** |
| Per-zone Dynamic Surge (`1.0x–2.0x`) + Polygon Geofences | Partial | **Yes** | Yes | ✅ **Done** |
| Zero-Hardcoding Platform Settings (`PlatformSettings.tsx`) | Yes | **Yes** | Yes | ✅ **Done** |
| Finance: Commission Ledger, Unpaid Lock Badge, Payout Runs | Yes | **Yes** | Yes | ✅ **Done** |
| Riders CRM (Wallet credits, suspend/reactivate) & Broadcasts | Yes | **Yes** | Yes | ✅ **Done** |
| Unified Audit Log & MFA-gated Refunds | Yes | **Yes** | Yes | ✅ **Done** |
| Interactive Revenue/Completion Charts & SLIPS Bank CSV | Partial | Sparklines + CSV | Yes | 🟡 **Polish (P1/P2)** |

---

## 3. Prototype Design Polish Checklist (Remaining Visual Delta)
1. **Rider Home:** Upgrade from `48%` map to `65–70%` gesture-draggable snap bottom sheet.
2. **Searching Radar:** Overlay pulsing Ceylon Heritage concentric radar rings directly on the live pickup pin on the map.
3. **Map Markers:** Custom SVG branded pins + bearing-rotated vehicle icons along routes.
4. **Driver Offer Takeover:** Highlight estimated **Net Take-Home** after commission + larger one-hand Accept slider.
5. **Rider Completion Sheet:** Combine animated checkmark, driver photo, fare breakdown, rating stars, and tip chips into one unified card.
