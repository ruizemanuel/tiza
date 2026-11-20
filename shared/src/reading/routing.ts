/** La preferencia del docente sobre las imágenes (spec §6.4, en ajustes). */
export type ImagePreference = 'devices_only' | 'auto' | 'cloud';

export interface RoutingInput {
  preference: ImagePreference;
  cloudImagesEnabled: boolean; // interruptor de todo el proyecto (Remote Config)
  localReading2: 'nano' | 'cloud'; // conmutador de la receta local (Remote Config)
  deviceCanReadLocal: boolean;
  localReaderActiveWithin24h: boolean; // algún equipo con lectura local activo en las últimas 24 h, este incluido
  online: boolean;
  forceCloud: boolean; // botón "leer ahora en la nube"
}

export type RecipeDecision =
  | { recipe: 'local'; reading2: 'nano' | 'cloud'; arbiter: boolean }
  | { recipe: 'cloud' }
  | { recipe: 'wait'; why: 'waiting_for_computer' | 'offline' }
  | { recipe: 'none'; why: 'no_reader' };

/** Si alguna imagen puede ir a un modelo en la nube. Con el interruptor apagado, todo es "Solo mis dispositivos". */
export function imagesToCloud(i: Pick<RoutingInput, 'preference' | 'cloudImagesEnabled'>): boolean {
  return i.cloudImagesEnabled && i.preference !== 'devices_only';
}

/** La receta para leer una tira en este equipo. Gana la primera regla que se cumple; los números son los del plan. */
export function chooseRecipe(i: RoutingInput): RecipeDecision {
  const toCloud = imagesToCloud(i); // 1
  const cloudNow: RecipeDecision = i.online ? { recipe: 'cloud' } : { recipe: 'wait', why: 'offline' };
  const waitComputer: RecipeDecision = { recipe: 'wait', why: 'waiting_for_computer' };
  if (i.forceCloud && toCloud) return cloudNow; // 2
  if (i.preference === 'cloud' && toCloud) return cloudNow; // 3
  if (i.deviceCanReadLocal) return { recipe: 'local', reading2: toCloud ? i.localReading2 : 'nano', arbiter: toCloud }; // 4
  if (i.preference === 'auto' && toCloud) return i.localReaderActiveWithin24h ? waitComputer : cloudNow; // 5
  return i.localReaderActiveWithin24h ? waitComputer : { recipe: 'none', why: 'no_reader' }; // 6
}
