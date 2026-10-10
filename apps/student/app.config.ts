import type { ConfigContext, ExpoConfig } from "expo/config";
import { palette } from "@a1/theme";

/**
 * The only place the app's native identity is set. Colours come from @a1/theme, never typed here.
 *
 * Things the product owner provides before a store build (see docs/STUDENT_APP.md):
 *  - icon.png / adaptive-icon.png / splash (placeholders: none are checked in)
 *  - google-services.json from the Firebase project, so push notifications work
 *    (point GOOGLE_SERVICES_JSON at it; the file is never committed)
 *  - the website host for app links (EXPO_PUBLIC_WEB_URL)
 */
export default ({ config }: ConfigContext): ExpoConfig => {
  const webUrl = process.env.EXPO_PUBLIC_WEB_URL ?? "http://localhost:3001";
  const host = (() => {
    try {
      return new URL(webUrl).host;
    } catch {
      return undefined;
    }
  })();
  const https = webUrl.startsWith("https://");

  return {
    ...config,
    name: "A1 Squad",
    slug: "a1-squad",
    version: "0.1.0",
    scheme: "a1squad",
    orientation: "portrait",
    userInterfaceStyle: "automatic",
    backgroundColor: palette.background,
    primaryColor: palette.primary,
    android: {
      package: "com.readefined.a1squad",
      versionCode: 1,
      googleServicesFile: process.env.GOOGLE_SERVICES_JSON,
      // Practice results and challenge links open in the app when it is installed.
      intentFilters:
        host && https
          ? [
              {
                action: "VIEW",
                autoVerify: true,
                data: [
                  { scheme: "https", host, pathPrefix: "/c/" },
                  { scheme: "https", host, pathPrefix: "/r/" },
                ],
                category: ["BROWSABLE", "DEFAULT"],
              },
            ]
          : [],
      // Nothing beyond internet and notifications. No location, contacts, microphone or camera permission.
      blockedPermissions: [
        "android.permission.ACCESS_FINE_LOCATION",
        "android.permission.ACCESS_COARSE_LOCATION",
        "android.permission.RECORD_AUDIO",
        "android.permission.READ_CONTACTS",
        "android.permission.CAMERA",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.READ_EXTERNAL_STORAGE",
      ],
    },
    web: { bundler: "metro", output: "single" },
    plugins: [
      "expo-router",
      "expo-secure-store",
      ["expo-notifications", { color: palette.primary }],
      ["expo-image-picker", { photosPermission: "A1 Squad reads the photo you choose, to send your exam result slip. Nothing else is read." }],
    ],
    experiments: { typedRoutes: true },
  };
};
