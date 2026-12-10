import React from 'react';
import {IntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import {MemoryRouter} from 'react-router-dom';
import {legacy_createStore as createStore} from 'redux';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import Login from 'components/login/login';
import messages from 'i18n/en.json';

function showLogin() {
    const state = {
        entities: {general: {config: {EnableSignInWithEmail: 'true', EnableSignInWithUsername: 'true'}, license: {IsLicensed: 'false'}}},
        requests: {users: {logout: {status: 'not_started'}}},
        storage: {initialized: true},
    };
    render(
        <Provider store={createStore(() => state)}>
            <IntlProvider locale='en' messages={messages}>
                <MemoryRouter initialEntries={['/login']}>
                    <Login/>
                </MemoryRouter>
            </IntlProvider>
        </Provider>,
    );
}

test('an empty login form asks for an email or username', async () => {
    const user = userEvent.setup();
    showLogin();
    await user.click(screen.getByRole('button', {name: 'Log in'}));
    expect(screen.getByText('Please enter your email or username')).toBeVisible();
});

test('a member who omits the password sees the password prompt', async () => {
    const user = userEvent.setup();
    showLogin();
    await user.type(screen.getByRole('textbox', {name: 'Email or Username'}), 'prune-member');
    await user.click(screen.getByRole('button', {name: 'Log in'}));
    expect(screen.getByText('Please enter your password')).toBeVisible();
});
