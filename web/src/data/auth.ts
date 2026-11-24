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
 * Reports the current user (null without a session) and each change. The first report comes when Auth has finished
 * loading the saved session, including the return from a redirect sign-in. Returns the function to cancel.
 */
export function subscribeUser(cb: (user: TizaUser | null) => void): () => void {
  const auth = getTizaAuth();
  // An error from the return of a redirect sign-in is only seen here.
  getRedirectResult(auth).catch((error: unknown) => console.error('Could not finish the Google sign-in', error));
  return onAuthStateChanged(auth, (user) => cb(user ? toTizaUser(user) : null));
}

/** Google in a popup window; if the browser blocks it, by redirect (the page reloads on return). */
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

/** The anonymous account of demo mode; returns its uid. If an anonymous account is already open, it is that one. */
export async function signInForDemo(): Promise<string> {
  return (await signInAnonymously(getTizaAuth())).user.uid;
}

export async function signOutUser(): Promise<void> {
  await signOut(getTizaAuth());
}
