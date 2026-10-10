import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/** Save a download to the phone's cache and hand it to the share sheet (so it can be opened, saved or sent). */
export async function saveFile(bytes: ArrayBuffer, name: string, contentType: string): Promise<void> {
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  file.write(new Uint8Array(bytes));
  if (await Sharing.isAvailableAsync()) await Sharing.shareAsync(file.uri, { mimeType: contentType, dialogTitle: name });
}
