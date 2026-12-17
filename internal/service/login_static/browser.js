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

export function loginLink() {
  const { pathname, search, hash } = location;
  return '/login?return=' + encodeURIComponent(pathname + search + hash);
}

// Only these exact application paths can be used after sign-in. In particular,
// never pass a scheme, authority, encoded path or dot segment to location.
function destination() {
  const target = new URLSearchParams(location.search).get('return') || '';
  const path = target.split(/[?#]/, 1)[0];
  if (!['/editor', '/editor/', '/editor/proposals', '/admin', '/admin/', '/admin/namespaces'].includes(path) || /[\x00-\x20\x7f]/.test(target)) return '/editor';
  return target;
}

const form = document.getElementById('login');
if (location.pathname === '/login' && form) {
  const token = document.getElementById('token');
  const submit = form.querySelector('button');
  const error = document.getElementById('loginError');
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const credential = token.value.trim();
    token.value = '';
    if (!credential) { token.focus(); return; }
    token.disabled = submit.disabled = true;
    error.hidden = true;
    try {
      await browserSession('POST', credential);
      location.replace(destination());
      return;
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
      token.disabled = submit.disabled = false;
      token.focus();
    }
  };
  window.addEventListener('pagehide', () => { token.value = ''; });
  token.disabled = submit.disabled = false;
  token.focus();
}
