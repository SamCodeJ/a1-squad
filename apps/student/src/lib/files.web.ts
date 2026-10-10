/** On the web a download is just a file the browser saves. */
export async function saveFile(bytes: ArrayBuffer, name: string, contentType: string): Promise<void> {
  const url = URL.createObjectURL(new Blob([bytes], { type: contentType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
