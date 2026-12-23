export interface SecureKeyStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

type NativeSecureStore = Pick<typeof import("expo-secure-store"), "getItemAsync" | "setItemAsync" | "deleteItemAsync">;

export class ExpoSecureKeyStore implements SecureKeyStore {
  constructor(private readonly native: NativeSecureStore) {}

  get(key: string) {
    return this.native.getItemAsync(key);
  }

  set(key: string, value: string) {
    return this.native.setItemAsync(key, value);
  }

  remove(key: string) {
    return this.native.deleteItemAsync(key);
  }
}

export class MemorySecureKeyStore implements SecureKeyStore {
  private values = new Map<string, string>();

  async get(key: string) {
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string) {
    this.values.set(key, value);
  }

  async remove(key: string) {
    this.values.delete(key);
  }
}
