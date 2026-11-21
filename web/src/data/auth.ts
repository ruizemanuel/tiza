import {
  AuthErrorCodes,
  GoogleAuthProvider,
  getRedirectResult,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import { getTizaAuth } from '../firebase';

export interface TizaUser {
  uid: string;
  isAnonymous: boolean;
  displayName: string | null;
}

function toTizaUser(user: User): TizaUser {
  return { uid: user.uid, isAnonymous: user.isAnonymous, displayName: user.displayName };
}

/**
 * Avisa el usuario actual (null sin sesión) y cada cambio. El primer aviso llega cuando Auth terminó de cargar la
 * sesión guardada, incluida la vuelta de un inicio por redirección. Devuelve la función para cancelar.
 */
export function subscribeUser(cb: (user: TizaUser | null) => void): () => void {
  const auth = getTizaAuth();
  // Un error de la vuelta de un inicio por redirección solo se ve acá.
  getRedirectResult(auth).catch((error: unknown) => console.error('No se pudo terminar el inicio de sesión con Google', error));
  return onAuthStateChanged(auth, (user) => cb(user ? toTizaUser(user) : null));
}

/** Google en una ventana emergente; si el navegador la bloquea, por redirección (la página se recarga al volver). */
export async function signInWithGoogle(): Promise<void> {
  const auth = getTizaAuth();
  const provider = new GoogleAuthProvider();
  try {
    await signInWithPopup(auth, provider);
  } catch (error) {
    if ((error as { code?: unknown }).code !== AuthErrorCodes.POPUP_BLOCKED) throw error;
    await signInWithRedirect(auth, provider);
  }
}

/** La cuenta anónima del modo demo; devuelve su uid. Si ya hay una cuenta anónima abierta, es esa. */
export async function signInForDemo(): Promise<string> {
  return (await signInAnonymously(getTizaAuth())).user.uid;
}

export async function signOutUser(): Promise<void> {
  await signOut(getTizaAuth());
}
