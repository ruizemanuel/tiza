import { CLOUD_TIMEOUT_MS, ON_DEVICE_TIMEOUT_MS } from '@tiza/shared';
import { InferenceMode, InferenceSource, getGenerativeModel } from 'firebase/ai';
import type { GenerativeModel, InlineDataPart, LanguageModelExpected } from 'firebase/ai';
import { getTizaAI } from '../firebase';
import { assertOnDeviceAdapter } from './deviceGuard';
import type { ModelCall, ModelClient, ModelResponse } from './modelClient';

const IMAGE_TYPES = ['image/jpeg', 'image/png'];

function onDeviceModel(call: ModelCall): GenerativeModel {
  const text: LanguageModelExpected = { type: 'text', languages: call.inputLanguages };
  return getGenerativeModel(getTizaAI(), {
    mode: InferenceMode.ONLY_ON_DEVICE,
    onDeviceParams: {
      createOptions: {
        expectedInputs: call.image ? [text, { type: 'image' }] : [text],
        expectedOutputs: [{ type: 'text', languages: call.inputLanguages }],
        initialPrompts: [{ role: 'system', content: [{ type: 'text', value: call.system }] }],
      },
      promptOptions: { responseConstraint: call.schema },
    },
  });
}

function cloudModel(call: ModelCall): GenerativeModel {
  // Sin modelo no hay valor por defecto: runTask ya lo exige, y aquí tampoco se elige uno.
  if (!call.cloudModel) throw new Error('llamada de nube sin modelo');
  // En modo híbrido el SDK ignora generationConfig y systemInstruction de nivel superior:
  // la configuración de la nube va en inCloudParams.
  return getGenerativeModel(
    getTizaAI(),
    {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: call.cloudModel,
        systemInstruction: call.system,
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: call.schema },
      },
    },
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
 * La promesa de `work`, o un rechazo con `on-device call timed out after 120 s` si no termina en `ms`. La promesa del
 * SDK puede no terminar nunca (una sesión de Chrome colgada): el plazo no la cancela, solo deja de esperarla.
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`on-device call timed out after ${ms / 1000} s`)), ms);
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

/** Traduce la fuente del SDK. Una fuente ausente o desconocida pasa tal cual: runTask la rechaza. */
function toSource(source: InferenceSource | undefined): ModelResponse['source'] {
  if (source === InferenceSource.ON_DEVICE) return 'ON_DEVICE';
  if (source === InferenceSource.IN_CLOUD) return 'IN_CLOUD';
  return source as never;
}

/** Cliente de Firebase AI Logic. No inicializa Firebase hasta la primera llamada. */
export function createFirebaseModelClient(): ModelClient {
  // Cada pedido local abre una sesión de Chrome nueva, y el SDK cierra la anterior solo dentro del mismo
  // modelo. Reutilizar el modelo deja una sola sesión viva por configuración. El texto de sistema y el
  // esquema son parte de la clave porque el SDK los fija al crear el modelo y no se pueden cambiar por pedido.
  const onDeviceModels = new Map<string, GenerativeModel>();
  function cachedOnDeviceModel(call: ModelCall): GenerativeModel {
    const key = JSON.stringify([call.inputLanguages, call.image !== undefined, call.system, call.schema]);
    let model = onDeviceModels.get(key);
    if (!model) {
      model = onDeviceModel(call);
      onDeviceModels.set(key, model);
    }
    return model;
  }

  // Una sola llamada local a la vez, para todas las claves: el SDK destruye la sesión anterior del modelo
  // al abrir la siguiente, y dos sesiones a la vez competirían por la GPU. Cada llamada espera a que la
  // anterior termine, bien o mal. Cada turno tiene ON_DEVICE_TIMEOUT_MS: al vencer, rechaza y la cola sigue con
  // el próximo, aunque la promesa del SDK no termine nunca.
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
        throw new Error(`tipo de imagen no admitido: "${call.image.type}" (solo image/jpeg o image/png)`);
      }
      const model = call.route === 'on_device' ? cachedOnDeviceModel(call) : cloudModel(call);
      if (call.route === 'on_device') assertOnDeviceAdapter(model);
      // Imagen primero y después el texto, como recomienda la guía de Gemini para una sola imagen.
      const parts = call.image ? [await imagePart(call.image), call.userText] : [call.userText];
      const send = () => model.generateContent(parts);
      const result = await (call.route === 'on_device' ? onDeviceTurn(send) : send());
      return { text: result.response.text(), source: toSource(result.response.inferenceSource) };
    },
  };
}
