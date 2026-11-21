import { useEffect, useState } from 'react';
import { subscribeSlipImages } from '../../data/repo';
import type { SlipImagesDoc } from '../../data/schema';

/**
 * Las imágenes de las tiras pedidas, de Firestore o de su caché, por id de tira. Lo ya leído queda al cambiar el
 * conjunto (así el recorte que se ve no parpadea); quien las usa toma solo las de la captura vigente (`reviewItem`).
 */
export function useSlipImages(uid: string, slipIds: string[]): Map<string, SlipImagesDoc> {
  const key = [...slipIds].sort().join(' ');
  const [images, setImages] = useState<Map<string, SlipImagesDoc>>(() => new Map());
  useEffect(() => {
    const ids = key ? key.split(' ') : [];
    const stops = ids.map((id) =>
      subscribeSlipImages(uid, id, (doc) =>
        setImages((prev) => {
          const next = new Map(prev);
          if (doc) next.set(id, doc);
          else next.delete(id);
          return next;
        }),
      ),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [uid, key]);
  return images;
}
