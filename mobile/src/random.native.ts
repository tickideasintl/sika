import { getRandomBytesAsync, randomUUID } from "expo-crypto";

export const randomBytes = (length: number): Promise<Uint8Array> => getRandomBytesAsync(length);
export const randomId = (): string => randomUUID();
