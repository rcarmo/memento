// Exercise the shared login page from the current section's sign-in link.
export async function enterToken(page, token) {
  await page.getByLabel('Access token', { exact: true }).fill(token);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export async function signIn(page, token) {
  await page.locator('#signInLink').click();
  await page.waitForURL(url => url.pathname === '/login');
  await enterToken(page, token);
}
