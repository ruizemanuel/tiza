import { CLOUD_TIMEOUT_MS, ON_DEVICE_TIMEOUT_MS } from '@tiza/shared';
import { InferenceMode, InferenceSource, getGenerativeModel } from 'firebase/ai';
import type { GenerativeModel, InlineDataPart, LanguageModelExpected, ModelParams, OnDeviceParams } from 'firebase/ai';
import { getTizaAI } from '../firebase';
import { assertOnDeviceAdapter } from './deviceGuard';
import { DEVICE_TIMEOUT_DETAIL } from './modelClient';
import type { ModelCall, ModelClient, ModelResponse } from './modelClient';

const IMAGE_TYPES = ['image/jpeg', 'image/png'];

/** La configuración del modelo local: los idiomas, la imagen si la hay, el texto de sistema y el esquema. */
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

/** La configuración de la nube. En modo híbrido el SDK ignora generationConfig y systemInstruction de nivel superior. */
function inCloudParams(call: ModelCall): ModelParams {
  // Sin modelo no hay valor por defecto: runTask ya lo exige, y aquí tampoco se elige uno.
  if (!call.cloudModel) throw new Error('llamada de nube sin modelo');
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
 * `prefer_on_device` (solo el mensaje del curso): en @firebase/ai 3.1.0, el SDK usa el modelo local si el navegador
 * tiene el API de Chrome y el modelo está `available` (sin descarga), y si no, el modelo de nube pedido. Una falla del
 * modelo local, ya elegido, no cae a la nube: rechaza. `inferenceSource` dice cuál respondió.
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
 * La promesa de `work`, o un rechazo con `on-device call timed out after 120 s` si no termina en `ms`. La promesa del
 * SDK puede no terminar nunca (una sesión de Chrome colgada): el plazo no la cancela, solo deja de esperarla.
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
  // Un modelo de preferir el dispositivo también abre sesiones locales: va en el mismo mapa, con su modo y su modelo
  // de nube en la clave.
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
      // Solo la nube no toca el dispositivo. Preferir el dispositivo puede correr en él: espera su turno en la misma
      // cola, y sin adaptador local el SDK la manda a la nube, que es lo que pide esa ruta (no lleva la protección).
      const device = call.route !== 'cloud';
      const model = device ? cachedDeviceModel(call) : cloudModel(call);
      if (call.route === 'on_device') assertOnDeviceAdapter(model);
      // Imagen primero y después el texto, como recomienda la guía de Gemini para una sola imagen.
      const parts = call.image ? [await imagePart(call.image), call.userText] : [call.userText];
      const send = () => model.generateContent(parts);
      const result = await (device ? onDeviceTurn(send) : send());
      return { text: result.response.text(), source: toSource(result.response.inferenceSource) };
    },
  };
}
