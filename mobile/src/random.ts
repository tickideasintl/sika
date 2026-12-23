import { randomBytes as nodeRandomBytes, randomUUID } from "node:crypto";

export const randomBytes = async (length: number): Promise<Uint8Array> => new Uint8Array(nodeRandomBytes(length));
export const randomId = (): string => randomUUID();
