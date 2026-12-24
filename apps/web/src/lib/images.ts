/** Image limits must match the API (apps/api/src/attachments/attachments.ts). */
export const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
export const MAX_IMAGES = 4;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export const attachmentUrl = (id: string) => `/api/attachments/${id}`;

export function readAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error(`Could not read ${file.name}`));
    r.readAsDataURL(file);
  });
}

/** Checks a picked or pasted file; returns an error message, or null when it is fine. */
export function checkImage(file: File) {
  if (!IMAGE_TYPES.includes(file.type)) return `${file.name}: only PNG, JPEG, WebP and GIF images are supported`;
  if (file.size > MAX_IMAGE_BYTES) return `${file.name}: images can be at most 6 MB`;
  return null;
}
