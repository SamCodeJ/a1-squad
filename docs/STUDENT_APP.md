# Student app (Android + web)

Expo SDK 57, React Native, same screens on Android and the web export.

## Run

```bash
npm run dev:api
npm run dev:student
```

Set `EXPO_PUBLIC_API_URL` (default `http://localhost:3000`) and `EXPO_PUBLIC_WEB_URL` (default `http://localhost:3001`).

## Size and data

- Keep the Android package under 30 MB: no extra icon fonts, KaTeX fonts are not bundled on Android (MathML in a WebView). Measure every store build.
- A 20-question drill payload is tens of KB (tested in `privacy-brand.test.ts`). Images on questions are the risk; compress them before shipping.

## Accessibility

Text uses `@a1/theme` sizes (body 16 sp, nothing under 13 sp) and `maxFontSizeMultiplier={2}`. Semantic states always pair colour with an icon and a label.

## Push

Register the device after sign-in (`src/lib/push.ts`). Production needs `google-services.json` from Firebase (never commit it; point `GOOGLE_SERVICES_JSON` at it). Quiet hours and marketing caps are enforced on the server.

## Not yet checked on a physical device

The CBT player, KaTeX fractions/square roots at the largest system font size, the share sheet, and a full mock on a low-end Android phone. Do that before the pilot.
