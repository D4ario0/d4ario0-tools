/** What new Workers deploy with: native Temporal is on from 2026-12-01. */
export const compatibilityDate = "2026-12-01";
/** A date before native Temporal, so std's polyfill fallback stays covered. */
export const legacyCompatibilityDate = "2025-01-01";
