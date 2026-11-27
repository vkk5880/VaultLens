import { describe,expect,it } from 'vitest';
import { LocalMetrics } from '../../src/core/telemetry/local-metrics';
import { MONITORING_POLICY } from '../../src/core/telemetry/monitoring';
describe('content-free local metrics',()=>{
 it('only retains fixed categories and finite durations',()=>{
  const metrics=new LocalMetrics();
  metrics.record('local','success',12.5);
  metrics.record('private-canary' as never,'failed',5);
  metrics.record('local','raw-token' as never,5);
  metrics.record('cloud','failed',NaN);
  expect(metrics.snapshot()).toEqual({'local:success':{count:1,totalMs:13}});
  metrics.clear();expect(metrics.snapshot()).toEqual({});
 });
 it('keeps remote monitoring and uploads off',()=>{
  expect(MONITORING_POLICY.enabled).toBe(false);
  expect(MONITORING_POLICY.uploadLocalMetrics).toBe(false);
 });
});
