// firebase.js: auth, live subscriptions, and every Firestore write.
//
//   users/{uid}/entries/{id}    { startedAt, minutes, source }
//   users/{uid}/meetings/{id}   the same, for meeting time
//   users/{uid}/settings/app    { intervalMinutes, resets }
//
// Meetings have their own collection so the widget, which reads only entries,
// never counts them.

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import {
  getAuth,
  signInAnonymously,
  signInWithPopup,
  signInWithCredential,
  linkWithPopup,
  signOut as firebaseSignOut,
  GoogleAuthProvider,
  onAuthStateChanged
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore,
  persistentLocalCache,
  persistentSingleTabManager,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

// Safe to commit: access is controlled by firestore.rules, not by hiding this.
// scriptable/Hours.js repeats apiKey and projectId.
const firebaseConfig = {
  apiKey: 'AIzaSyDs-H4grv6Ti6UKTL0JHG_8FvP08vV-9bg',
  authDomain: 'hour-tracker-ce485.firebaseapp.com',
  projectId: 'hour-tracker-ce485',
  storageBucket: 'hour-tracker-ce485.firebasestorage.app',
  messagingSenderId: '388018522367',
  appId: '1:388018522367:web:2766da98af7809d3f6e4ca'
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

// Queues writes while offline and sends them on reconnect.
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() })
});

/** `name` is 'entries' or 'meetings'. */
const col = (name) => collection(db, 'users', auth.currentUser.uid, name);
const settingsRef = () => doc(db, 'users', auth.currentUser.uid, 'settings', 'app');

export function createId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export const addEntry = (name, { id, ...fields }) => setDoc(doc(col(name), id), fields);
export const deleteEntry = (name, id) => deleteDoc(doc(col(name), id));
export const saveSettings = (patch) => setDoc(settingsRef(), patch, { merge: true });

/** The credential the widget signs in with. Firebase refresh tokens can be
 *  reused, so the widget acts as this same user and needs no extra rules. */
export const widgetKey = () => auth.currentUser.refreshToken;

/**
 * Signs in with Google. An anonymous user is linked, which keeps the uid and
 * so keeps their hours. If the Google account already has its own hours,
 * `confirmSwitch` decides whether to move to it and leave these behind.
 */
export async function signIn(confirmSwitch) {
  const provider = new GoogleAuthProvider();
  if (!auth.currentUser) return signInWithPopup(auth, provider);

  try {
    await linkWithPopup(auth.currentUser, provider);
  } catch (error) {
    if (error.code !== 'auth/credential-already-in-use') throw error;
    if (confirmSwitch()) await signInWithCredential(auth, GoogleAuthProvider.credentialFromError(error));
  }
}

export const signOut = () => firebaseSignOut(auth);

/** The account as the UI shows it. Linking does not fire onAuthStateChanged,
 *  so callers re-read this after signIn. */
export function currentAccount() {
  const user = auth.currentUser;
  return user && { email: user.email || '', anonymous: user.isAnonymous };
}

/** Signs in (anonymously if need be) and keeps the callbacks fed. */
export function start({ onAccount, onEntries, onSettings, onError }) {
  let unsubscribers = [];

  onAuthStateChanged(auth, (user) => {
    // Drop the previous account's listeners first
    unsubscribers.forEach((off) => off());
    unsubscribers = [];
    onAccount();

    if (!user) {
      signInAnonymously(auth).catch(onError);
      return;
    }

    unsubscribers = [
      ...['entries', 'meetings'].map((name) =>
        onSnapshot(
          col(name),
          (snap) => onEntries(name, snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
          onError
        )
      ),
      onSnapshot(settingsRef(), (snap) => onSettings(snap.data() || {}), onError)
    ];
  });
}
