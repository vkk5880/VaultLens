import {describe,expect,it} from 'vitest';
import {composerModes,preferLocal} from '../../src/components/ChatControls';
describe('workspace route intents',()=>{
 it('shows exactly five distinct product modes',()=>expect(new Set(composerModes.map(x=>x.value)).size).toBe(5));
 it('keeps auto and device preference local when ready',()=>{
  expect(preferLocal('auto',true)).toBe(true);expect(preferLocal('prefer-device',true)).toBe(true);
  expect(preferLocal('auto',false)).toBe(false);expect(preferLocal('cloud-only',true)).toBe(false);
 });
});
