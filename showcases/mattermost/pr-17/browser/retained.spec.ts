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

  test.describe('Password recovery', () => {
    test.beforeEach(async ({ screen }) => {
      await screen.getByRole('link', 'Forgot your password?').tap();
    });

    test('the login link opens password recovery and Back returns to login', async ({ screen }) => {
      await expect(screen.getByRole('heading', 'Password Reset')).toBeVisible();

      await screen.getByRole('link', 'Back').tap();

      await expect(screen.getByRole('heading', 'Log in to your account')).toBeVisible();
    });
  });
});
