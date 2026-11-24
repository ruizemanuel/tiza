import { describe, expect, it, vi } from 'vitest';
import template from '../../remoteconfig.template.json';
import { CONFIG_DEFAULTS, configValues, parseConfig } from '../src/data/remoteConfig';

// The connection to Remote Config is checked in the browser (task 6); here only the pure functions and the template.
vi.mock('../src/firebase', () => ({}));

const LIST_KEYS = ['cloud_reader1_models', 'cloud_reader2_models', 'arbiter_models', 'text_models'];

describe('parseConfig', () => {
  it('without keys: the default values, without problems', () => {
    expect(parseConfig({})).toEqual({ config: CONFIG_DEFAULTS, problems: [] });
  });

  it('a key with undefined counts as absent', () => {
    expect(parseConfig({ retention_days: undefined })).toEqual({ config: CONFIG_DEFAULTS, problems: [] });
  });

  it('the default values are those of the brief', () => {
    expect(CONFIG_DEFAULTS).toEqual({
      cloudImagesEnabled: true,
      arbiterAutoAccept: false,
      localReading2: 'nano',
      models: {
        reader1: ['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite'],
        reader2: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
        arbiter: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
      },
      textModels: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'],
      retentionDays: 7,
      demoDailyCallLimit: 80,
    });
  });

  it('reads each well-formed key', () => {
    const { config, problems } = parseConfig({
      cloud_images_enabled: 'false',
      arbiter_auto_accept: 'true',
      local_reading2_source: 'cloud',
      cloud_reader1_models: '["gemini-a"]',
      cloud_reader2_models: '["gemini-b","gemini-a"]',
      arbiter_models: '["gemini-c"]',
      text_models: '["gemini-d"]',
      retention_days: '90',
      demo_daily_call_limit: '0',
    });
    expect(problems).toEqual([]);
    expect(config).toEqual({
      cloudImagesEnabled: false,
      arbiterAutoAccept: true,
      localReading2: 'cloud',
      models: { reader1: ['gemini-a'], reader2: ['gemini-b', 'gemini-a'], arbiter: ['gemini-c'] },
      textModels: ['gemini-d'],
      retentionDays: 90,
      demoDailyCallLimit: 0,
    });
  });

  it.each([
    ['cloud_images_enabled', 'yes'],
    ['cloud_images_enabled', 'TRUE'],
    ['arbiter_auto_accept', 'yes'],
    ['arbiter_auto_accept', ''],
    ['local_reading2_source', 'gpu'],
    ['retention_days', '0'],
    ['retention_days', '91'],
    ['retention_days', '7.5'],
    ['retention_days', 'siete'],
    ['retention_days', ''],
    ['demo_daily_call_limit', '-1'],
    ['demo_daily_call_limit', '1001'],
    ['demo_daily_call_limit', '1e2'],
    ...LIST_KEYS.flatMap((key) => [
      [key, '[]'],
      [key, 'not json'],
      [key, '[""]'],
      [key, '["   "]'],
      [key, '[1]'],
      [key, '"gemini-a"'],
      [key, '{"a":"gemini-a"}'],
      [key, '["gemini-a",null]'],
    ]),
  ])('%s = %j: default value and a problem with the key', (key, value) => {
    const { config, problems } = parseConfig({ [key]: value });
    expect(config).toEqual(CONFIG_DEFAULTS);
    expect(problems).toHaveLength(1);
    expect(problems[0].startsWith(`${key}: `)).toBe(true);
    expect(problems[0].length).toBeGreaterThan(`${key}: `.length);
  });

  it('each key is treated separately', () => {
    const { config, problems } = parseConfig({ retention_days: '0', demo_daily_call_limit: '5', arbiter_auto_accept: 'yes' });
    expect(config).toEqual({ ...CONFIG_DEFAULTS, demoDailyCallLimit: 5 });
    expect(problems).toHaveLength(2);
    expect(problems.some((p) => p.startsWith('retention_days: '))).toBe(true);
    expect(problems.some((p) => p.startsWith('arbiter_auto_accept: '))).toBe(true);
  });

  it('a valid list is trimmed and without repeats, in its order', () => {
    const { config, problems } = parseConfig({
      cloud_reader1_models: '[" gemini-b ","gemini-a","gemini-b","gemini-a "]',
    });
    expect(problems).toEqual([]);
    expect(config.models.reader1).toEqual(['gemini-b', 'gemini-a']);
  });

  it('a list with a model id that parseReading would reject gets the default one', () => {
    for (const value of ['["Gemini-3.5-flash-lite"]', '["gemini 3"]', '["gemini-nano"]', '["teacher"]']) {
      const { config, problems } = parseConfig({ arbiter_models: value });
      expect(config.models.arbiter).toEqual(CONFIG_DEFAULTS.models.arbiter);
      expect(problems).toHaveLength(1);
      expect(problems[0].startsWith('arbiter_models: ')).toBe(true);
    }
  });

  it('does not share the lists of CONFIG_DEFAULTS', () => {
    const { config } = parseConfig({});
    config.models.reader1.push('other');
    config.textModels.push('other');
    expect(CONFIG_DEFAULTS.models.reader1).toHaveLength(2);
    expect(CONFIG_DEFAULTS.textModels).toHaveLength(2);
  });
});

describe('configValues', () => {
  it('round trip with parseConfig', () => {
    expect(parseConfig(configValues(CONFIG_DEFAULTS))).toEqual({ config: CONFIG_DEFAULTS, problems: [] });
  });

  it('the lists go as compact JSON', () => {
    expect(configValues(CONFIG_DEFAULTS).cloud_reader1_models).toBe('["gemini-3.1-flash-lite","gemini-3.5-flash-lite"]');
  });
});

describe('remoteconfig.template.json', () => {
  const parameters = template.parameters as Record<string, { defaultValue: { value: string }; description: string; valueType: string }>;

  it('has the same keys and values as CONFIG_DEFAULTS', () => {
    const defaults = configValues(CONFIG_DEFAULTS);
    expect(Object.keys(parameters).sort()).toEqual(Object.keys(defaults).sort());
    for (const [key, value] of Object.entries(defaults)) expect(parameters[key].defaultValue.value).toBe(value);
  });

  it('each key has a description and the type that corresponds to it', () => {
    const types: Record<string, string> = {
      cloud_images_enabled: 'BOOLEAN',
      arbiter_auto_accept: 'BOOLEAN',
      local_reading2_source: 'STRING',
      cloud_reader1_models: 'JSON',
      cloud_reader2_models: 'JSON',
      arbiter_models: 'JSON',
      text_models: 'JSON',
      retention_days: 'NUMBER',
      demo_daily_call_limit: 'NUMBER',
    };
    for (const [key, parameter] of Object.entries(parameters)) {
      expect(parameter.valueType).toBe(types[key]);
      expect(parameter.description.length).toBeGreaterThan(0);
      expect(parameter.description.length).toBeLessThanOrEqual(256);
    }
  });
});
