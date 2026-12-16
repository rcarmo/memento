export async function request(token, action, payload) {
  const response = await fetch('/editor/api/' + action, {
    method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || result.message || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return result;
}
