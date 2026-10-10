/**
 * Where the API lives. Set EXPO_PUBLIC_API_URL when you build or start the app.
 *  - Android emulator talking to an API on your computer: http://10.0.2.2:3000
 *  - A real phone on the same Wi-Fi: http://<your computer's address>:3000
 *  - Production / staging: the https address of the API
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:3000").replace(/\/+$/, "");

/** The public website (challenge links, parent consent page, privacy and terms). */
export const WEB_URL = (process.env.EXPO_PUBLIC_WEB_URL ?? "http://localhost:3001").replace(/\/+$/, "");

export const PRIVACY_URL = `${WEB_URL}/privacy`;
export const TERMS_URL = `${WEB_URL}/terms`;
