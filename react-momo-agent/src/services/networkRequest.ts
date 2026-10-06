/** Use a clear connection message when a request cannot reach the server. */
export async function networkRequest(input: RequestInfo | URL, options?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, options);
  } catch {
    throw new Error('Internet connection needed to perform this task.');
  }
}
