import test from 'node:test';
import assert from 'node:assert/strict';
import {highLimits} from './owner.mjs';

test('default and conservative presets are not high limits', () => {
  assert.equal(highLimits({}), false);
  assert.equal(highLimits({duration_s:'86400', max_sigs:'20', usdc_op:'2000000', usdc_total:'10000000', weth_op:'1000000000000000', weth_total:'5000000000000000', gas_wei:'5000000000000000'}), false);
});

test('each elevated limit is detected', () => {
  assert.equal(highLimits({duration_s:'86401'}), true);
  assert.equal(highLimits({max_sigs:'51'}), true);
  assert.equal(highLimits({gas_wei:'10000000000000001'}), true);
  assert.equal(highLimits({usdc_op:'100000001'}), true);
  assert.equal(highLimits({usdc_total:'500000001'}), true);
  assert.equal(highLimits({weth_op:'5000000000000001'}), true);
  assert.equal(highLimits({weth_total:'10000000000000001'}), true);
});

test('exact safe thresholds are not high limits', () => {
  assert.equal(highLimits({duration_s:'86400', max_sigs:'50', gas_wei:'10000000000000000', usdc_op:'100000000', usdc_total:'500000000', weth_op:'5000000000000000', weth_total:'10000000000000000'}), false);
});
