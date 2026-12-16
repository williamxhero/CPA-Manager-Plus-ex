import { describe, expect, it } from 'vitest';
import {
  classifyQwenPlanEndpoint,
  defaultQwenPlanEndpoint,
  readQwenPlanEndpointIssue,
  QWEN_CODING_PLAN_URLS,
  QWEN_LEGACY_TOKEN_PLAN_URL,
  QWEN_TOKEN_PLAN_URL,
} from './qwenPlanProducts';

const CODING_CHINA = 'https://coding.dashscope.aliyuncs.com/v1';
const CODING_INTL = 'https://coding-intl.dashscope.aliyuncs.com/v1';
const CUSTOM = 'https://proxy.example.internal/qwen/v1';

describe('Qwen plan endpoints', () => {
  it('states the official default endpoints for both products', () => {
    expect(QWEN_TOKEN_PLAN_URL).toBe(
      'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1'
    );
    expect(QWEN_CODING_PLAN_URLS).toEqual([CODING_CHINA, CODING_INTL]);
    expect(defaultQwenPlanEndpoint('token-plan')).toBe(QWEN_TOKEN_PLAN_URL);
    // Coding Plan has two official regions, so the Manager never picks one for the operator.
    expect(defaultQwenPlanEndpoint('coding-plan')).toBe('');
  });

  it('classifies only official hosts and never guesses a custom one', () => {
    expect(classifyQwenPlanEndpoint(QWEN_TOKEN_PLAN_URL)).toBe('token-plan');
    expect(classifyQwenPlanEndpoint('https://token-plan.maas.qwencloudapi.com./compatible-mode/v1')).toBe(
      'token-plan'
    );
    expect(classifyQwenPlanEndpoint(QWEN_LEGACY_TOKEN_PLAN_URL)).toBe('token-plan');
    expect(classifyQwenPlanEndpoint('https://token-plan.cn-hangzhou.maas.aliyuncs.com/v1')).toBe(
      'token-plan'
    );
    expect(classifyQwenPlanEndpoint(CODING_CHINA)).toBe('coding-plan');
    expect(classifyQwenPlanEndpoint(CODING_INTL)).toBe('coding-plan');
    expect(classifyQwenPlanEndpoint(CUSTOM)).toBe('unknown');
    expect(classifyQwenPlanEndpoint('https://token-plan.cn-beijing.maas.qianwenaiapi.com/v1')).toBe('unknown');
    expect(classifyQwenPlanEndpoint('')).toBe('unknown');
    expect(classifyQwenPlanEndpoint('not a url')).toBe('unknown');
  });

  it('reports a coding plan enrollment that never states its own endpoint', () => {
    // A blank URL inherits the official Token Plan default, so it cannot describe Coding Plan.
    expect(readQwenPlanEndpointIssue('coding-plan', '')).toBe('endpoint_required');
    expect(readQwenPlanEndpointIssue('coding-plan', '   ')).toBe('endpoint_required');
    // A blank URL is the documented way to accept the Token Plan default.
    expect(readQwenPlanEndpointIssue('token-plan', '')).toBeNull();
  });

  it('reports an official endpoint that belongs to the other product', () => {
    expect(readQwenPlanEndpointIssue('coding-plan', QWEN_TOKEN_PLAN_URL)).toBe('endpoint_mismatch');
    expect(readQwenPlanEndpointIssue('token-plan', CODING_CHINA)).toBe('endpoint_mismatch');
    expect(readQwenPlanEndpointIssue('token-plan', CODING_INTL)).toBe('endpoint_mismatch');
  });

  it('accepts a coherent official endpoint and any custom endpoint', () => {
    expect(readQwenPlanEndpointIssue('token-plan', QWEN_TOKEN_PLAN_URL)).toBeNull();
    expect(readQwenPlanEndpointIssue('token-plan', QWEN_LEGACY_TOKEN_PLAN_URL)).toBeNull();
    expect(readQwenPlanEndpointIssue('coding-plan', CODING_CHINA)).toBeNull();
    expect(readQwenPlanEndpointIssue('coding-plan', CODING_INTL)).toBeNull();
    // Custom hosts carry no product evidence, so the Manager must not invent one.
    expect(readQwenPlanEndpointIssue('token-plan', CUSTOM)).toBeNull();
    expect(readQwenPlanEndpointIssue('coding-plan', CUSTOM)).toBeNull();
  });

  it('recognises the official Coding Plan endpoints as known declarations', () => {
    // A trailing slash is the same endpoint, so it must classify the same way.
    expect(classifyQwenPlanEndpoint(`${CODING_CHINA}/`)).toBe('coding-plan');
    expect(readQwenPlanEndpointIssue('coding-plan', `${CODING_INTL}/`)).toBeNull();
  });
});
