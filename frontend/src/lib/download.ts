/** Save text as a file on this device (Blob + object URL, revoked after the click). Nothing is uploaded. */
export function downloadText(fileName: string, text: string, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Some browsers start the download after the click returns: revoke a little later.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
