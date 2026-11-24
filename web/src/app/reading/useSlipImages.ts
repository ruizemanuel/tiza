import { useEffect, useState } from 'react';
import { subscribeSlipImages } from '../../data/repo';
import type { SlipImagesDoc } from '../../data/schema';

/**
 * The images of the requested slips, from Firestore or its cache, by slip id. What was already loaded stays when the
 * set changes (so the visible crop does not flicker); whoever uses them takes only those of the current capture
 * (`reviewItem`).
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
