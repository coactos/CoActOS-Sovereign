/** The app's side of CoActOS's sending service (`control/src/push.ts`), which reaches phones whose app is closed. */
export const PUSH_SERVICE = 'https://control.coactos.com';

async function call(url: string, method: 'POST' | 'DELETE', body: unknown, fetchFn: typeof fetch): Promise<{ handle?: string }> {
  const res = await fetchFn(`${url}/api/v1/push/phones`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`The sending service answered ${res.status}`);
  return res.json() as Promise<{ handle?: string }>;
}

/**
 * Register a phone for one organization. The handle that comes back is for that organization's server only,
 * so that no two of them can tell it is the same phone. Pass the earlier one to keep it.
 */
export async function registerPhone(phone: { token: string; platform: 'apns' | 'fcm'; handle?: string }, url = PUSH_SERVICE, fetchFn: typeof fetch = fetch): Promise<string> {
  const { handle } = await call(url, 'POST', phone, fetchFn);
  if (!handle) throw new Error('The sending service gave no handle');
  return handle;
}

/** From now on nothing sent with this handle arrives. */
export async function forgetPhone(handle: string, url = PUSH_SERVICE, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(url, 'DELETE', { handle }, fetchFn);
}
