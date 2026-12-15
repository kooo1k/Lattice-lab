import { describe, expect, it } from 'vitest';
import { canReplayRequest, canonicalRecordingRequest, recordingKey } from './recordings';

describe('recording keys', () => {
  it('matches the exported GET key after removing the workspace and record query fields', async () => {
    const path = '/ledger?workspaceId=macro&limit=500&record=false';
    expect(canonicalRecordingRequest(path)).toBe('{"method":"GET","path":"/ledger","query":{"limit":"500"}}');
    expect(await recordingKey(path)).toBe('49af586acd4f23e24b4af636a2a7a265cf9300a966625f30ebe4677c1a466b12');
  });

  it('matches the exported POST key and preserves literal UTF-8 in a nested batch', async () => {
    const path = '/studies/run-batch';
    const init = {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'macro', record: false,
        items: [{ studyId: 'adf', workspaceId: 'macro', record: false, params: { z: 2, label: 'Bai–Perron' } }],
      }),
    };
    expect(canonicalRecordingRequest(path, init)).toBe('{"body":{"items":[{"params":{"label":"Bai–Perron","z":2},"studyId":"adf"}]},"method":"POST","path":"/studies/run-batch"}');
    expect(await recordingKey(path, init)).toBe('60c8aee41bca295b463fdf9ec4f52c2239ae171611bc6bb1d02d68b7e792b35a');
  });

  it('sorts object members by code point and preserves array order', () => {
    const init = { method: 'POST', body: '{"10":10,"2":2,"😀":[{"z":3,"record":false},{"a":1}],"":0}' };
    expect(canonicalRecordingRequest('/test', init)).toBe('{"body":{"10":10,"2":2,"":0,"😀":[{"z":3},{"a":1}]},"method":"POST","path":"/test"}');
  });

  it('refuses writes even when their replay keys could match a read-only preview', () => {
    expect(canReplayRequest('/studies/run-batch', { method: 'POST', body: '{"items":[{"record":true}]}' })).toBe(false);
    expect(canReplayRequest('/ledger?record=true')).toBe(false);
    expect(canReplayRequest('/studies/share')).toBe(false);
    expect(canReplayRequest('/portfolio/some-wallet')).toBe(false);
    expect(canReplayRequest('/studies/run', { method: 'POST', body: '{"record":false}' })).toBe(true);
  });
});
