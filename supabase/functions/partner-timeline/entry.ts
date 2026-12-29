type Recap = { title: string; sets: number; volumeLb: number; minutes: number; prs: number; performedAt: number };
type Entry = { photo: string | null; recap: Recap | null; caption: string };

function text(value: unknown, max: number) {
  return typeof value === 'string' && value.length <= max && !/[\u0000-\u0008\u000b-\u001f]/.test(value) ? value.trim() : null;
}

function validPhoto(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 220000 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    const jpeg = atob(value.slice(23));
    return jpeg.length > 100 && jpeg.endsWith('\xff\xd9');
  } catch { return false; }
}

export function readEntry(body: Record<string, unknown>): Entry | null {
  const caption = text(body.caption ?? '', 240);
  if (caption === null) return null;
  const photo = body.photo ?? null;
  if (photo !== null && !validPhoto(photo)) return null;
  let recap: Recap | null = null;
  if (body.recap != null) {
    const row = body.recap as Recap;
    const title = text(row.title, 72);
    const { sets, volumeLb, minutes, prs, performedAt } = row;
    if (!title || ![sets, volumeLb, minutes, prs].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 1e9) ||
        !Number.isSafeInteger(performedAt) || performedAt <= 0 || performedAt > 8.64e15) return null;
    recap = { title, sets, volumeLb, minutes, prs, performedAt };
  }
  return photo || recap ? { photo: photo as string | null, caption, recap } : null;
}

export function pairedDevice(devices: string[], device: string) {
  if (devices.length !== 2 || !devices.includes(device)) return;
  return devices.find(other => other !== device);
}
