// Whether this browser was last seen signed in. The standalone landing page
// loads the authentication code, which is large, only for those browsers. It
// is a hint: the session itself is still confirmed with the server.
const KEY = "hey-hey:signed-in";
// Kept after sign-out, to point a returning visitor at the way back in.
const HISTORY_KEY = "hey-hey:has-signed-in";

export function rememberSignIn(signedIn: boolean) {
  try {
    const { localStorage } = window;
    // A browser recorded before the history key existed keeps its history.
    if (signedIn || localStorage.getItem(KEY) !== null) {
      localStorage.setItem(HISTORY_KEY, "true");
    }
    if (signedIn) {
      localStorage.setItem(KEY, "true");
    } else {
      localStorage.removeItem(KEY);
    }
  } catch (error) {
    console.warn("Could not remember the sign-in state.", error);
  }
}

const isRecorded = (key: string): boolean => {
  try {
    return window.localStorage.getItem(key) !== null;
  } catch (error) {
    console.warn("Could not read the remembered sign-in state.", error);
    return false;
  }
};

export function wasSignedIn(): boolean {
  return isRecorded(KEY);
}

export function hasSignedInBefore(): boolean {
  return isRecorded(HISTORY_KEY) || wasSignedIn();
}
