// Whether this browser was last seen signed in. The standalone landing page
// loads the authentication code, which is large, only for those browsers. It
// is a hint: the session itself is still confirmed with the server.
const KEY = "hey-hey:signed-in";

export function rememberSignIn(signedIn: boolean) {
  try {
    if (signedIn) {
      window.localStorage.setItem(KEY, "true");
    } else {
      window.localStorage.removeItem(KEY);
    }
  } catch (error) {
    console.warn("Could not remember the sign-in state.", error);
  }
}

export function wasSignedIn(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== null;
  } catch (error) {
    console.warn("Could not read the remembered sign-in state.", error);
    return false;
  }
}
