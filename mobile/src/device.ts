/**
 * The device side of CoActOS: the embedded VTA layer (identity, on-device trust
 * DB, root seed in the Keychain/Keystore) and the CoActOS app context (client
 * for organizations' instances, plus the list of organizations joined).
 */
import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import { EmbeddedVtaLayer, type SecretStore } from '@coactos/vta-core';
import { ExpoSqliteDataSource } from '@coactos/vta-core/expo';
import { AgentClient, CoactosClient, decodeLog, type ChatStore } from '@coactos/client-core';

/**
 * Keychain items readable only while the device is unlocked and never synced
 * to other devices or backups. Deliberately NOT `requireAuthentication`: such
 * items become unreadable when the user's biometrics change, which would lock
 * people out of their identity. A biometric app lock is a separate UI concern.
 */
const KEYCHAIN = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export function secureStore(prefix = ''): SecretStore {
  return {
    get: (key) => SecureStore.getItemAsync(prefix + key, KEYCHAIN),
    set: (key, value) => SecureStore.setItemAsync(prefix + key, value, KEYCHAIN),
    delete: (key) => SecureStore.deleteItemAsync(prefix + key, KEYCHAIN),
  };
}

export interface SavedInstance {
  url: string;
  orgName: string;
  role: 'founding_admin' | 'member';
  addedAt: number;
}

/**
 * Chat key state for one organization (sender keys this phone made or received),
 * kept in the app's context database, not in the identity store.
 */
export async function chatStore(instance: string): Promise<ChatStore> {
  const db = await SQLite.openDatabaseAsync('coactos-context.db');
  await db.execAsync('CREATE TABLE IF NOT EXISTS chat_kv (instance TEXT NOT NULL, k TEXT NOT NULL, v TEXT NOT NULL, PRIMARY KEY (instance, k))');
  return {
    get: async (k) => (await db.getFirstAsync<{ v: string }>('SELECT v FROM chat_kv WHERE instance = ? AND k = ?', [instance, k]))?.v ?? null,
    set: async (k, v) => { await db.runAsync('INSERT OR REPLACE INTO chat_kv (instance, k, v) VALUES (?, ?, ?)', [instance, k, v]); },
  };
}

/** The organizations this person has joined (CoActOS context data, not identity data). */
export class InstanceRegistry {
  readonly #db: SQLite.SQLiteDatabase;

  private constructor(db: SQLite.SQLiteDatabase) {
    this.#db = db;
  }

  static async open(name = 'coactos-context.db'): Promise<InstanceRegistry> {
    const db = await SQLite.openDatabaseAsync(name);
    await db.execAsync(`
      CREATE TABLE IF NOT EXISTS instances (
        url       TEXT PRIMARY KEY,
        org_name  TEXT NOT NULL,
        role      TEXT NOT NULL,
        added_at  INTEGER NOT NULL
      )`);
    return new InstanceRegistry(db);
  }

  async list(): Promise<SavedInstance[]> {
    const rows = await this.#db.getAllAsync<{ url: string; org_name: string; role: SavedInstance['role']; added_at: number }>(
      'SELECT url, org_name, role, added_at FROM instances ORDER BY added_at',
    );
    return rows.map((r) => ({ url: r.url, orgName: r.org_name, role: r.role, addedAt: r.added_at }));
  }

  async save(i: Omit<SavedInstance, 'addedAt'>): Promise<void> {
    await this.#db.runAsync(
      `INSERT INTO instances (url, org_name, role, added_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (url) DO UPDATE SET org_name = excluded.org_name, role = excluded.role`,
      [i.url, i.orgName, i.role, Date.now()],
    );
  }

  async remove(url: string): Promise<void> {
    await this.#db.runAsync('DELETE FROM instances WHERE url = ?', [url]);
  }
}

export interface Device {
  vta: EmbeddedVtaLayer;
  client: CoactosClient;
  instances: InstanceRegistry;
}

let device: Promise<Device> | null = null;

export function getDevice(): Promise<Device> {
  device ??= (async () => {
    const ds = await ExpoSqliteDataSource.open(SQLite.openDatabaseAsync, 'vta-trust.db');
    const vta = await EmbeddedVtaLayer.open(ds, secureStore());
    return { vta, client: new CoactosClient(vta), instances: await InstanceRegistry.open() };
  })();
  return device;
}

/** An AI agent this person runs with their own AI tool, as this phone acts for it. `known`: one it has made before. */
export async function ownAgent(label: string, known?: { did: string; log: string[] }): Promise<AgentClient> {
  const { vta } = await getDevice();
  const db = await ExpoSqliteDataSource.open(SQLite.openDatabaseAsync, ':memory:');
  return new AgentClient(await vta.agentIdentity(db, label, known && { did: known.did, log: decodeLog(known.log) }));
}
