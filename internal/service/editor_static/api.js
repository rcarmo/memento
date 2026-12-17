export async function request(action, payload) {
  const headers = { 'Content-Type': 'application/json' };
  const response = await fetch('/editor/api/' + action, {
    method: 'POST', cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers, body: JSON.stringify(payload),
  });
  // A redacted transport failure can have an empty body. Keep its status,
  // especially 401 (lock the tab) and 5xx (indeterminate mutations).
  const result = await response.json().catch(() => null);
  if (!result) {
    const error = new Error(action === 'search' ? 'Search unavailable. Try again or choose full text.' : 'No response from Memento.');
    if (!response.ok) error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(result.error || result.message || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return result;
}

export async function browserSession(method = 'GET', credential = undefined) {
  const response = await fetch('/auth/session', {
    method, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
    body: method === 'POST' ? JSON.stringify(credential === undefined ? {} : { credential }) : undefined,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Browser session unavailable.');
    error.status = response.status;
    throw error;
  }
  return result;
}
