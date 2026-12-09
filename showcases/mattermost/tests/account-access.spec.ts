import { credentials, expect, test } from 'e2e';

test.describe('Mattermost account access', () => {
  test.beforeEach(async ({ app, screen }) => {
    await app.open('/login');
    await screen.getByRole('link', 'View in Browser').tap();
  });

  test('a member reaches Town Square after signing in', async ({ screen }) => {
    await screen.getByRole('textbox', 'Email or Username').fill(credentials.user('member').username);
    await screen.getByRole('textbox', 'Password').fill(credentials.user('member').password);
    await screen.getByRole('button', 'Log in').tap();

    await expect(screen.getByRole('button', 'town square channel menu')).toBeVisible();
    await expect(screen.getByRole('textbox', 'Write to Town Square')).toBeEditable();
  });

  test('an empty login form asks for an email or username', async ({ screen }) => {
    await screen.getByRole('button', 'Log in').tap();

    await expect(screen.getByText('Please enter your email or username')).toBeVisible();
  });

  test('a member who omits the password sees the password prompt', async ({ screen }) => {
    await screen.getByRole('textbox', 'Email or Username').fill(credentials.user('member').username);
    await screen.getByRole('button', 'Log in').tap();

    await expect(screen.getByText('Please enter your password')).toBeVisible();
  });

  test('the Show password control reveals the password field', async ({ screen }) => {
    await screen.getByRole('button', 'Show password').tap();

    await expect(screen.getByRole('textbox', 'Password')).toHaveAttribute('type', 'text');
    await expect(screen.getByRole('button', 'Hide password')).toBeVisible();
  });

  test.describe('Password recovery', () => {
    test.beforeEach(async ({ screen }) => {
      await screen.getByRole('link', 'Forgot your password?').tap();
    });

    test('the login link opens an editable password reset form', async ({ screen }) => {
      await expect(screen.getByRole('heading', 'Password Reset')).toBeVisible();
      await expect(screen.getByRole('textbox', 'Email')).toBeEditable();
    });

    test('an empty reset request shows an email validation error', async ({ screen }) => {
      await screen.getByRole('button', 'Reset my password').tap();

      await expect(screen.getByText('Please enter a valid email address.')).toBeVisible();
    });

    test('Back returns to the login form', async ({ screen }) => {
      await screen.getByRole('link', 'Back').tap();

      await expect(screen.getByRole('heading', 'Log in to your account')).toBeVisible();
    });
  });
});
