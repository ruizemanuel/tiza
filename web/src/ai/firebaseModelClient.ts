import { CLOUD_TIMEOUT_MS, ON_DEVICE_TIMEOUT_MS } from '@tiza/shared';
import { InferenceMode, InferenceSource, getGenerativeModel } from 'firebase/ai';
import type { GenerativeModel, InlineDataPart, LanguageModelExpected, ModelParams, OnDeviceParams } from 'firebase/ai';
import { getTizaAI } from '../firebase';
import { assertOnDeviceAdapter } from './deviceGuard';
import { DEVICE_TIMEOUT_DETAIL } from './modelClient';
import type { ModelCall, ModelClient, ModelResponse } from './modelClient';

const IMAGE_TYPES = ['image/jpeg', 'image/png'];

/** The local model's configuration: the languages, the image if there is one, the system text and the schema. */
function onDeviceParams(call: ModelCall): OnDeviceParams {
  const text: LanguageModelExpected = { type: 'text', languages: call.inputLanguages };
  return {
    createOptions: {
      expectedInputs: call.image ? [text, { type: 'image' }] : [text],
      expectedOutputs: [{ type: 'text', languages: call.inputLanguages }],
      initialPrompts: [{ role: 'system', content: [{ type: 'text', value: call.system }] }],
    },
    promptOptions: { responseConstraint: call.schema },
  };
}

/** The cloud configuration. In hybrid mode the SDK ignores the top-level generationConfig and systemInstruction. */
function inCloudParams(call: ModelCall): ModelParams {
  // Without a model there is no default value: runTask already requires one, and here none is chosen either.
  if (!call.cloudModel) throw new Error('cloud call without a model');
  return {
    model: call.cloudModel,
    systemInstruction: call.system,
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: call.schema },
  };
}

function onDeviceModel(call: ModelCall): GenerativeModel {
  return getGenerativeModel(getTizaAI(), { mode: InferenceMode.ONLY_ON_DEVICE, onDeviceParams: onDeviceParams(call) });
}

function cloudModel(call: ModelCall): GenerativeModel {
  return getGenerativeModel(getTizaAI(), { mode: InferenceMode.ONLY_IN_CLOUD, inCloudParams: inCloudParams(call) }, { timeout: CLOUD_TIMEOUT_MS });
}

/**
 * `prefer_on_device` (only the class message): in @firebase/ai 3.1.0, the SDK uses the local model if the browser has
 * the Chrome API and the model is `available` (no download), and otherwise the requested cloud model. A failure of the
 * local model, once chosen, does not fall back to the cloud: it rejects. `inferenceSource` says which one answered.
 */
function preferOnDeviceModel(call: ModelCall): GenerativeModel {
  return getGenerativeModel(
    getTizaAI(),
    { mode: InferenceMode.PREFER_ON_DEVICE, inCloudParams: inCloudParams(call), onDeviceParams: onDeviceParams(call) },
    { timeout: CLOUD_TIMEOUT_MS },
  );
}

async function imagePart(image: Blob): Promise<InlineDataPart> {
  const bytes = new Uint8Array(await image.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return { type: 'inlineData', inlineData: { mimeType: image.type, data: btoa(binary) } };
}

/**
 * The promise of `work`, or a rejection with `on-device call timed out after 120 s` if it does not finish in `ms`. The
 * SDK's promise may never finish (a hung Chrome session): the deadline does not cancel it, it only stops waiting.
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${DEVICE_TIMEOUT_DETAIL} after ${ms / 1000} s`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Translates the SDK's source. A missing or unknown source passes through as is: runTask rejects it. */
function toSource(source: InferenceSource | undefined): ModelResponse['source'] {
  if (source === InferenceSource.ON_DEVICE) return 'ON_DEVICE';
  if (source === InferenceSource.IN_CLOUD) return 'IN_CLOUD';
  return source as never;
}

/** Firebase AI Logic client. It does not initialize Firebase until the first call. */
export function createFirebaseModelClient(): ModelClient {
  // Each local request opens a new Chrome session, and the SDK closes the previous one only within the same
  // model. Reusing the model leaves a single live session per configuration. The system text and the
  // schema are part of the key because the SDK fixes them when the model is created and they cannot be changed per
  // request. A prefer-the-device model also opens local sessions: it goes in the same map, with its mode and its
  // cloud model in the key.
  const deviceModels = new Map<string, GenerativeModel>();
  function cachedDeviceModel(call: ModelCall): GenerativeModel {
    const prefer = call.route === 'prefer_on_device';
    const key = JSON.stringify([prefer ? call.cloudModel : null, call.inputLanguages, call.image !== undefined, call.system, call.schema]);
    let model = deviceModels.get(key);
    if (!model) {
      model = prefer ? preferOnDeviceModel(call) : onDeviceModel(call);
      deviceModels.set(key, model);
    }
    return model;
  }

  // One local call at a time, for all keys: the SDK destroys the model's previous session when it opens the
  // next one, and two sessions at once would compete for the GPU. Each call waits for the previous one to
  // finish, well or badly. Each turn has ON_DEVICE_TIMEOUT_MS: when it expires, it rejects and the queue moves on to
  // the next one, even if the SDK's promise never finishes.
  let deviceQueue: Promise<unknown> = Promise.resolve();
  function onDeviceTurn<T>(run: () => Promise<T>): Promise<T> {
    const turn = deviceQueue.then(() => withDeadline(run(), ON_DEVICE_TIMEOUT_MS));
    deviceQueue = turn.then(
      () => undefined,
      () => undefined,
    );
    return turn;
  }

  return {
    async initDeviceModel(onProgress) {
      const model = getGenerativeModel(getTizaAI(), {
        mode: InferenceMode.ONLY_ON_DEVICE,
        onDeviceParams: {
          createOptions: {
            expectedInputs: [{ type: 'text', languages: ['en', 'es'] }, { type: 'image' }],
            expectedOutputs: [{ type: 'text', languages: ['en', 'es'] }],
          },
        },
      });
      assertOnDeviceAdapter(model);
      await model.initializeDeviceModel(onProgress);
    },

    async generate(call) {
      if (call.image && !IMAGE_TYPES.includes(call.image.type)) {
        throw new Error(`unsupported image type: "${call.image.type}" (only image/jpeg or image/png)`);
      }
      // Only the cloud does not touch the device. Preferring the device may run on it: it waits its turn in the same
      // queue, and without a local adapter the SDK sends it to the cloud, as that route asks (it has no guard).
      const device = call.route !== 'cloud';
      const model = device ? cachedDeviceModel(call) : cloudModel(call);
      if (call.route === 'on_device') assertOnDeviceAdapter(model);
      // Image first and then the text, as the Gemini guide recommends for a single image.
      const parts = call.image ? [await imagePart(call.image), call.userText] : [call.userText];
      const send = () => model.generateContent(parts);
      const result = await (device ? onDeviceTurn(send) : send());
      return { text: result.response.text(), source: toSource(result.response.inferenceSource) };
    },
  };
}
