// Keep one PNG in memory briefly; each reply fits the normal redaction and IPC limits.
let pending:
  | { id: string; data: string; isCurrent: () => boolean; until: number }
  | undefined;

export function clearShot() {
  pending = undefined;
}

export function shotError(code: string): never {
  throw Object.assign(Error(code), { code });
}

export function shotPage(id?: string, offset = 0) {
  const p = pending;
  if (
    !p ||
    p.id !== id ||
    p.until <= Date.now() ||
    !p.isCurrent() ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= p.data.length
  )
    shotError("SHOT_EXPIRED");
  const end = Math.min(offset + 1024 * 1024, p.data.length);
  const chunks = p.data.slice(offset, end).match(/.{1,16384}/g)!;
  const next = end < p.data.length ? end : null;
  if (next === null) clearShot();
  return { id: p.id, chunks, next };
}

export function startShot(data: string, isCurrent: () => boolean) {
  if (!data || data.length > 64 * 1024 * 1024) shotError("SHOT_SIZE");
  const id = crypto.randomUUID();
  pending = { id, data, isCurrent, until: Date.now() + 30000 };
  const first = shotPage(id);
  if (first.next !== null) {
    setTimeout(() => {
      if (pending?.id === id) clearShot();
    }, 30000);
  }
  return first;
}
