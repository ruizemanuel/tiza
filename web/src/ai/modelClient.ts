import type { JsonSchema, Route } from '@tiza/shared';

/** Una llamada de un solo turno a un modelo, ya armada por runTask. */
export interface ModelCall {
  route: Route;
  /** Modelo de nube: solo en las rutas 'cloud' y 'prefer_on_device', donde runTask siempre lo pone. */
  cloudModel?: string;
  system: string;
  userText: string;
  image?: Blob;
  schema: JsonSchema;
  inputLanguages: string[];
}

export interface ModelResponse {
  text: string;
  source: 'ON_DEVICE' | 'IN_CLOUD';
}

export interface ModelClient {
  initDeviceModel(onProgress?: (fraction: number) => void): Promise<void>;
  generate(call: ModelCall): Promise<ModelResponse>;
}
