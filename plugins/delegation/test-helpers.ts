// Test helpers for the delegation plugin: an in-memory mock host context.
// Used by delegation.test.ts (and any handler tests) to exercise hook handlers
// without a real OpenCode host.

export interface MockSession {
  agent?: string;
  parentID?: string;
}

export interface MockContextOptions {
  sessions?: Record<string, MockSession>;
  storage?: Map<string, any>;
}

export function createMockContext(options: MockContextOptions = {}) {
  const storage = options.storage ?? new Map<string, any>();
  const sessions = options.sessions ?? {};
  const logs: { level: string; message: string }[] = [];
  return {
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: any) => {
        storage.set(key, value);
      },
    },
    session: {
      get: async ({ sessionID }: { sessionID: string }) => sessions[sessionID],
      log: (entry: { level: string; message: string }) => {
        logs.push(entry);
      },
    },
    _storage: storage,
    _logs: logs,
    _sessions: sessions,
  };
}