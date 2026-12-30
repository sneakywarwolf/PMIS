/** The session is over and the app is about to leave the page by itself: typed text must not hold it there. */
export const SIGNED_OUT = 'pmis:signed-out';
export const discardUnsaved = () => window.dispatchEvent(new Event(SIGNED_OUT));
