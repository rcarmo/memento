export async function request(token, action, payload) {
  const response = await fetch('/editor/api/' + action, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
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
