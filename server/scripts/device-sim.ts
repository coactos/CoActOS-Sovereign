/**
 * A simulated CoActOS device for tests and the dev-enroll script: the real
 * device stack (EmbeddedVtaLayer + CoactosClient), with an in-memory SQLite
 * trust DB and an in-memory secret store instead of expo-sqlite and the
 * Keychain.
 */
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { EmbeddedVtaLayer, type SecretStore } from '@coactos/vta-core';
import { CoactosClient } from '@coactos/client-core';

export interface SimulatedDevice {
  vta: EmbeddedVtaLayer;
  client: CoactosClient;
  secrets: Map<string, string>;
}

export async function simulatedDevice(opts: { fetch?: typeof fetch } = {}): Promise<SimulatedDevice> {
  const secrets = new Map<string, string>();
  const store: SecretStore = {
    get: async (k) => secrets.get(k) ?? null,
    set: async (k, v) => void secrets.set(k, v),
    delete: async (k) => void secrets.delete(k),
  };
  const vta = await EmbeddedVtaLayer.open(new SqliteDataSource(':memory:'), store);
  return { vta, client: new CoactosClient(vta, { fetch: opts.fetch }), secrets };
}

/** A device that already has a VTA. */
export async function deviceWithVta(name: string, opts: { fetch?: typeof fetch } = {}) {
  const d = await simulatedDevice(opts);
  const created = await d.vta.createVta(name);
  return { ...d, did: created.did, mnemonic: created.mnemonic };
}
