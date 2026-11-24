/** The teacher's preference about images (spec §6.4, in settings). */
export type ImagePreference = 'devices_only' | 'auto' | 'cloud';

export interface RoutingInput {
  preference: ImagePreference;
  cloudImagesEnabled: boolean; // project-wide switch (Remote Config)
  localReading2: 'nano' | 'cloud'; // toggle of the local recipe (Remote Config)
  deviceCanReadLocal: boolean;
  localReaderActiveWithin24h: boolean; // some device with local reading active in the last 24 h, this one included
  online: boolean;
  forceCloud: boolean; // "read now in the cloud" button
}

export type RecipeDecision =
  | { recipe: 'local'; reading2: 'nano' | 'cloud'; arbiter: boolean }
  | { recipe: 'cloud' }
  | { recipe: 'wait'; why: 'waiting_for_computer' | 'offline' }
  | { recipe: 'none'; why: 'no_reader' };

/** Whether any image can go to a cloud model. With the switch off, everything is "Only my devices". */
export function imagesToCloud(i: Pick<RoutingInput, 'preference' | 'cloudImagesEnabled'>): boolean {
  return i.cloudImagesEnabled && i.preference !== 'devices_only';
}

/** The recipe to read a slip on this device. The first rule that holds wins; the numbers are the plan's. */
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
