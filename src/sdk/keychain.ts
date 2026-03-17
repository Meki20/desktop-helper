const SERVICE_NAME = "desktop-helper";

// Keychain abstraction — wraps OS credential storage.
// In production this would call into a Rust-side keytar/keyring integration.
// For now, provides the API surface that modules program against.
export const keychain = {
  async get(key: string): Promise<string | null> {
    try {
      const stored = localStorage.getItem(`${SERVICE_NAME}:${key}`);
      return stored;
    } catch {
      return null;
    }
  },

  async set(key: string, value: string): Promise<void> {
    localStorage.setItem(`${SERVICE_NAME}:${key}`, value);
  },

  async remove(key: string): Promise<void> {
    localStorage.removeItem(`${SERVICE_NAME}:${key}`);
  },

  async has(key: string): Promise<boolean> {
    return localStorage.getItem(`${SERVICE_NAME}:${key}`) !== null;
  },
};
