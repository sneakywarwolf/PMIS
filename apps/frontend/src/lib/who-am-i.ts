/**
 * Asks the server who is signed in. Only an answer about the session ("no", 401 or 403) means signed out. A refusal for
 * too many requests, a server error or a dropped connection says nothing about it, so the question is asked again:
 * otherwise a busy minute throws a signed-in person to the login page.
 */
export async function askWhoAmI<T>(ask: () => Promise<T>, wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<T> {
  const delays = [1000, 2000, 4000, 8000, 15000, 30000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await ask();
    } catch (error: any) {
      const status = error?.response?.status;
      if ((status !== undefined && status !== 429 && status < 500) || attempt >= delays.length) throw error;
      await wait(delays[attempt]);
    }
  }
}
