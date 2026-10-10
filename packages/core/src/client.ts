/**
 * The browser/React Native-safe part of `@a1/core`.
 *
 * `index.ts` also exports modules that use Node's `crypto` (password and OTP
 * hashing, webhook signatures, coupon codes). Those must never be bundled into
 * the Android app or the web dashboards, and would not even load there.
 * Front ends import from "@a1/core/client"; the API imports "@a1/core".
 * A test (client-entry.test.ts) fails if this file ever pulls in Node-only code.
 */
export * from "./locale";
export * from "./exams";
export * from "./grading";
export * from "./scoring";
export * from "./prediction";
export * from "./attempts";
export * from "./shuffle";
export * from "./entitlements";
export * from "./rewards";
export * from "./safety";
export * from "./consent";
export * from "./rbac";
export * from "./content";
export * from "./importers";
export * from "./sharecard";
export * from "./messages";
export * from "./clientPayload";
export * from "./numeric";
export * from "./selection";
export * from "./timing";
export * from "./diagnostic";
export * from "./report";
export * from "./explanation";
export * from "./revenge";
export * from "./dailyplan";
export * from "./planconfig";
export * from "./gamification";
export * from "./notifications";
export * from "./mathtext";
