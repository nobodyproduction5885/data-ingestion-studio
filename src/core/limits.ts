export const MAX_INFUSION_INPUT_BYTES = 5_000_000;
export const MAX_WORKSPACE_BACKUP_BYTES = 50_000_000;

export function assertByteLimit(byteLength: number, maxBytes: number, label: string): void {
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    throw new Error(`${label} size could not be validated.`);
  }
  if (byteLength > maxBytes) {
    throw new Error(`${label} is ${Math.ceil(byteLength / 1_000_000)} MB; the maximum is ${maxBytes / 1_000_000} MB.`);
  }
}

export function assertTextByteLimit(input: string, maxBytes: number, label: string): void {
  assertByteLimit(new TextEncoder().encode(input).byteLength, maxBytes, label);
}
