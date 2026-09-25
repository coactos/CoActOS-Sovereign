/** The device probe checks on-device identity storage, which the web app does not have. */
export interface CheckResult {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

export async function runProbe(): Promise<CheckResult[]> {
  return [{ name: 'device probe', ok: true, ms: 0, detail: 'Not applicable in the browser: identity lives on your phone or in the agent-app.' }];
}
